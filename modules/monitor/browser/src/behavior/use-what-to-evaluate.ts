/**
 * The one statement behind What to evaluate (Query text, Simple and Variables parts, the
 * describeQuery parse after a pause), the level it runs at, when a conversation ends and when a
 * batch runs. ADR-235, ADR-260, ADR-261.
 */
import {
  useLwqlStatementParse,
  type LwqlStatementParse,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
  type StatementCheckLike,
} from "@langwatch/analytics-client";
import {
  monitorQueryLevelOf,
  monitorRunsAfterOf,
  type MonitorBatchPeriod,
  type MonitorQueryDescription,
  type MonitorQueryLevel,
} from "@langwatch/monitor-contract";
import { useRef, useState } from "react";

import {
  batchItemOf,
  batchScheduleOf,
  newBatchMinuteOf,
  batchBoundingOf,
  type BatchBounding,
  viewerTimeZone,
  withSlot,
  withWindowDays,
  type BatchSchedule,
  type BatchSlot,
} from "../model/online-evaluation-batch.ts";
import {
  DEFAULT_END_RULE,
  endRuleDraftOf,
  endRuleIssueOf,
  endRuleIssuesOf,
  endRuleOf,
  type EndRuleDraft,
  type EndRuleIssues,
} from "../model/online-evaluation-end-rule.ts";
import {
  defaultPartsFor,
  partsAcrossLevels,
  partsFromPlan,
  printStatement,
  printsBack,
  unreadPartsFor,
  type EditorLevel,
  type LevelChoice,
  type QueryParts,
} from "../model/online-evaluation-query-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** What monitor reads from an accepted parse. */
type MonitorParse = Readonly<{
  parts: QueryParts;
  /** What the parse says a deterministic check would refuse in it (ADR-247). */
  deterministicIssues: readonly string[];
  /** The evaluations the parse says the statement runs after (ADR-254). */
  runsAfter: readonly string[];
}>;

function initialFor({ level, isBatch }: { level: EditorLevel; isBatch: boolean }) {
  const parts = defaultPartsFor(level);
  return {
    statement: printStatement(parts, level, { isBatch }),
    parsed: {
      parts,
      deterministicIssues: [],
      runsAfter: [],
    } satisfies MonitorParse,
  };
}

/** A saved statement before describe draws it: no parts yet, so the words wait for the parse. */
const UNDRAWN: MonitorParse = {
  parts: { conditions: [], variables: [] },
  deterministicIssues: [],
  runsAfter: [],
};

/** How long the end condition waits after the last edit before the server reads it. */
const END_RULE_CHECK_DELAY_MS = 400;

export type WhatToEvaluate = Readonly<{
  /** The statement as the member wrote it or the words printed it. */
  statement: string;
  /** The statement a save, Test it and the estimate send: a batch's is bounded by its window. */
  sentStatement: string;
  /** The parts of this statement when they are drawn, else of the last statement that parsed. */
  parts: QueryParts;
  /** Whether the parts print back this whole statement, so an edit in words keeps all of it. */
  isEditableInWords: boolean;
  /** Whether the parts hold less than their statement says (GROUP BY, ORDER BY, comments). */
  isBeyondWords: boolean;
  check: StatementCheckLike;
  /** Whether describe has accepted this very statement; nothing is counted before that. */
  isConfirmed: boolean;
  /** What a deterministic check would refuse in the last statement that parsed (ADR-247). */
  deterministicIssues: readonly string[];
  /** The evaluations the last statement that parsed runs after, as the server reads it. */
  runsAfter: readonly string[];
  /** What one judged item is: a trace or a conversation, at batch level too. */
  level: EditorLevel;
  /** The level whose variables the query selects: a level change that keeps the query leaves it. */
  variablesLevel: EditorLevel;
  /** Whether the evaluation judges batches on a schedule rather than each item as it arrives. */
  isBatch: boolean;
  /** The level a save writes and the server reads. */
  savedLevel: MonitorQueryLevel;
  /** Picks a trace, a conversation or a batch; a batch keeps the item it had. */
  setLevel: (choice: LevelChoice) => void;
  /** At batch level, what one judged item is. */
  setBatchItem: (item: EditorLevel) => void;
  /** When a batch runs; read only at batch level. */
  schedule: BatchSchedule;
  setBatchPeriod: (period: MonitorBatchPeriod) => void;
  /** Moves the batch's hour or weekday. */
  setBatchSlot: (slot: Partial<BatchSlot>) => void;
  /** How many days back each batch reads. */
  setBatchWindowDays: (windowDays: number) => void;
  /** When a conversation ends; read only at conversation level. */
  endRule: EndRuleDraft;
  setEndRule: (endRule: EndRuleDraft) => void;
  /** What stops the end rule from being saved, its condition as the server read it included. */
  endRuleIssues: EndRuleIssues;
  writeStatement: (statement: string) => void;
  editParts: (parts: QueryParts) => void;
  retry: () => void;
}>;

/** describeQuery's answer as the parse loop reads it: monitor's parse, or the refusal. */
function translateDescribeAnswer({
  answer,
  shownAt,
}: {
  answer: MonitorQueryDescription | undefined;
  /** Where a place describe reports in the sent statement sits in the member's text. */
  shownAt: BatchBounding["shownAt"];
}): LwqlStatementAnswer<MonitorParse> | undefined {
  if (answer === undefined) return undefined;
  if (!answer.valid) {
    const issues = answer.issues.map(({ at, ...issue }) => {
      const shown = at ? shownAt(at) : undefined;
      return shown ? { ...issue, at: shown } : issue;
    });
    return { valid: false, issues };
  }
  return {
    valid: true,
    parsed: {
      parts: partsFromPlan(answer.matchPlan),
      deterministicIssues: (answer.deterministicIssues ?? []).map((issue) => issue.message),
      runsAfter: monitorRunsAfterOf(answer.matchPlan),
    },
  };
}

/** monitor.describeQuery for one statement, as the parse loop reads an answer. */
function useMonitorDescribe({
  projectId,
  level,
  schedule,
  bounding,
}: {
  projectId: string;
  level: MonitorQueryLevel;
  schedule: BatchSchedule | null;
  bounding: BatchBounding;
}): LwqlDescribeResult<MonitorParse> {
  const query = bounding.statement;
  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level, query, ...(schedule ? { schedule } : {}) },
    { enabled: query.length > 0 },
  );
  return {
    data: translateDescribeAnswer({ answer: describe.data, shownAt: bounding.shownAt }),
    isFetching: describe.isFetching,
    isError: describe.isError,
    refetch: () => {
      void describe.refetch();
    },
  };
}

/**
 * The server's reading of the "Also ends when" condition: describe asked with the end rule, of
 * which only the end rule's issues are kept. Asked only while a condition is set.
 */
function useEndConditionIssue({
  projectId,
  level,
  statement,
  endRule,
}: {
  projectId: string;
  level: MonitorQueryLevel;
  statement: string;
  endRule: EndRuleDraft;
}): EndRuleIssues {
  const rule = endRuleOf(endRule);
  const draft = JSON.stringify({ statement: statement.trim(), rule });
  const settled = useDebouncedValue({ value: draft, delayMs: END_RULE_CHECK_DELAY_MS });
  const isAsked =
    level === "conversation" && rule.alsoEndsWhen !== null && statement.trim().length > 0;
  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level, query: statement.trim(), endRule: rule },
    { enabled: isAsked && settled === draft },
  );
  const answer = isAsked && settled === draft ? describe.data : undefined;
  const issue = answer?.valid === false ? answer.issues.find((i) => i.field === "endRule") : null;
  return issue ? endRuleIssueOf(issue) : {};
}

/** The item level and whether it is judged in batches. */
type HeldLevel = Readonly<{ level: EditorLevel; isBatch: boolean }>;

function levelKeyOf({ level, isBatch }: HeldLevel): string {
  return `${isBatch ? "batch:" : ""}${level}`;
}

/** What a pick in the level picker holds: a batch keeps the item it had. */
function heldLevelOf({ choice, level }: { choice: LevelChoice; level: EditorLevel }): HeldLevel {
  return choice === "batch" ? { level, isBatch: true } : { level: choice, isBatch: false };
}

function endRuleDraftOrDefault(stored: unknown): EndRuleDraft {
  return stored === undefined || stored === null ? DEFAULT_END_RULE : endRuleDraftOf(stored);
}

/** The level a stored evaluation opens at; a batch's item is the view its statement reads. */
function initialHeldLevelOf({
  initialLevel,
  initialStatement,
}: {
  initialLevel: string | undefined;
  initialStatement: string | undefined;
}): HeldLevel {
  const stored = monitorQueryLevelOf(initialLevel ?? "trace");
  if (stored === "batch") return { level: batchItemOf(initialStatement), isBatch: true };
  return { level: stored === "conversation" ? "conversation" : "trace", isBatch: false };
}

/** The level, whether it is a batch and the batch's schedule, as the editor holds them. */
function useLevelState({
  projectId,
  initialLevel,
  initialStatement,
  initialSchedule,
}: {
  projectId: string;
  initialLevel: string | undefined;
  initialStatement: string | undefined;
  initialSchedule: unknown;
}) {
  const [held, set] = useState<HeldLevel>(() =>
    initialHeldLevelOf({ initialLevel, initialStatement }),
  );
  const newMinute = newBatchMinuteOf(projectId);
  const [schedule, setSchedule] = useState<BatchSchedule>(() =>
    batchScheduleOf({ stored: initialSchedule, newMinute, timezone: viewerTimeZone() }),
  );
  const savedLevel: MonitorQueryLevel = held.isBatch ? "batch" : held.level;
  return {
    ...held,
    savedLevel,
    schedule,
    /** The schedule describe reads: only a batch's. */
    sentSchedule: held.isBatch ? schedule : null,
    set,
    setPeriod: (period: MonitorBatchPeriod) =>
      setSchedule(withSlot({ schedule, slot: { period }, newMinute })),
    setSlot: (slot: Partial<BatchSlot>) => setSchedule(withSlot({ schedule, slot, newMinute })),
    setWindowDays: (windowDays: number) => setSchedule(withWindowDays({ schedule, windowDays })),
  };
}

/** The statement a level change prints: the parts the new level keeps, or with none its default. */
function reprintedFor({
  statement,
  from,
  next,
  isSaved,
}: {
  statement: Readonly<{ isEditableInWords: boolean; parsed: MonitorParse }>;
  from: EditorLevel;
  next: HeldLevel;
  isSaved: boolean;
}) {
  const parts = statement.isEditableInWords
    ? partsAcrossLevels({ parts: statement.parsed.parts, from, to: next.level })
    : unreadPartsFor({ level: next.level, isSaved });
  return {
    parsed: { ...statement.parsed, parts },
    statement: printStatement(parts, next.level, { isBatch: next.isBatch }),
  };
}

/**
 * The level whose variables the judge reads. A level change that keeps a query Simple cannot show
 * keeps them too, until describe accepts another query, or one the level before had refused.
 */
function useVariablesLevel({
  statement,
  level,
}: {
  statement: Pick<
    LwqlStatementParse<MonitorParse>,
    "statement" | "check" | "isConfirmed" | "isEditableInWords"
  >;
  level: EditorLevel;
}) {
  const [variablesLevel, setVariablesLevel] = useState(level);
  const [keptStatement, setKeptStatement] = useState<string | undefined>(undefined);
  const isAcceptedHere = statement.isConfirmed && statement.statement !== keptStatement;
  if (variablesLevel !== level && (statement.isEditableInWords || isAcceptedHere)) {
    setVariablesLevel(level);
  }
  return {
    variablesLevel,
    setVariablesLevel,
    keepVariables: () => {
      if (statement.check.status !== "invalid") setKeptStatement(statement.statement);
    },
  };
}

export function useWhatToEvaluate({
  projectId,
  initialStatement,
  initialLevel,
  initialEndRule,
  initialSchedule,
  isSaved = false,
}: {
  projectId: string;
  /** The saved statement an edit starts from; absent, a new evaluation's default. */
  initialStatement?: string | undefined;
  /** Whether this edits a saved evaluation; a template's statement starts a new one. */
  isSaved?: boolean;
  /** The level as stored, such as `thread`; absent, a trace. */
  initialLevel?: string | undefined;
  /** The end rule as stored. */
  initialEndRule?: unknown;
  /** The batch schedule as stored. */
  initialSchedule?: unknown;
}): WhatToEvaluate {
  const held = useLevelState({ projectId, initialLevel, initialStatement, initialSchedule });
  const { level, isBatch, schedule, savedLevel } = held;
  const [endRule, setEndRule] = useState<EndRuleDraft>(() => endRuleDraftOrDefault(initialEndRule));
  // Switching back to a level brings back the statement it had, as written.
  const remembered = useRef<Partial<Record<string, string>>>({});
  const boundingFor = (text: string): BatchBounding =>
    isBatch
      ? batchBoundingOf({ statement: text, item: level })
      : { statement: text, shownAt: (at) => at };
  const sentOf = (text: string) => boundingFor(text).statement;
  const useDescribe = (query: string) =>
    useMonitorDescribe({
      projectId,
      level: savedLevel,
      schedule: held.sentSchedule,
      bounding: boundingFor(query),
    });
  const statement = useLwqlStatementParse<MonitorParse>({
    initialStatement,
    initial: initialFor({ level, isBatch }),
    undrawn: UNDRAWN,
    useDescribe,
    printsBack: ({ statement: text, parsed }) =>
      printsBack({ statement: sentOf(text), parts: parsed.parts, level, isBatch }),
  });
  const { variablesLevel, setVariablesLevel, keepVariables } = useVariablesLevel({
    statement,
    level,
  });
  const endConditionIssue = useEndConditionIssue({
    projectId,
    level: savedLevel,
    statement: statement.statement,
    endRule,
  });

  const switchTo = (next: HeldLevel) => {
    const fromKey = levelKeyOf({ level, isBatch });
    const toKey = levelKeyOf(next);
    if (fromKey === toKey) return;
    // Words hold this statement in full or it stays as the member wrote it, never half of it.
    if (!statement.isEditableInWords && statement.statement.trim().length > 0) {
      keepVariables();
      held.set(next);
      return;
    }
    remembered.current[fromKey] = statement.statement;
    held.set(next);
    setVariablesLevel(next.level);
    const kept = remembered.current[toKey];
    if (kept !== undefined) statement.writeStatement(kept);
    else statement.editParsed(reprintedFor({ statement, from: level, next, isSaved }));
  };

  return {
    statement: statement.statement,
    sentStatement: sentOf(statement.statement),
    parts: statement.parsed.parts,
    isEditableInWords: statement.isEditableInWords,
    isBeyondWords: statement.isBeyondWords,
    check: statement.check,
    isConfirmed: statement.isConfirmed,
    deterministicIssues: statement.accepted.deterministicIssues,
    runsAfter: statement.accepted.runsAfter,
    level,
    variablesLevel,
    isBatch,
    savedLevel,
    setLevel: (choice) => switchTo(heldLevelOf({ choice, level })),
    setBatchItem: (item) => switchTo({ level: item, isBatch: true }),
    schedule,
    setBatchPeriod: held.setPeriod,
    setBatchSlot: held.setSlot,
    setBatchWindowDays: held.setWindowDays,
    endRule,
    setEndRule,
    endRuleIssues: { ...endConditionIssue, ...definedOf(endRuleIssuesOf(endRule)) },
    writeStatement: statement.writeStatement,
    editParts: (parts) =>
      statement.editParsed({
        parsed: { ...statement.parsed, parts },
        statement: printStatement(parts, level, { isBatch }),
      }),
    retry: statement.retry,
  };
}

/** The issues that are set, so an unset one does not hide the server's. */
function definedOf(issues: EndRuleIssues): EndRuleIssues {
  return Object.fromEntries(Object.entries(issues).filter(([, value]) => value !== undefined));
}
