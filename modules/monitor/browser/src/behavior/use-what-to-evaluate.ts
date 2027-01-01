/**
 * The one statement behind What to evaluate (Query text, Simple and Variables parts, the
 * describeQuery parse after a pause), the level it runs at, when a conversation ends and when a
 * batch runs. ADR-235, ADR-260, ADR-261.
 */
import {
  useLwqlStatementParseOf,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
  type StatementCheckLike,
} from "@langwatch/analytics-client";
import {
  monitorRunsAfterOf,
  type MonitorBatchPeriod,
  type MonitorQueryDescription,
  type MonitorQueryLevel,
} from "@langwatch/monitor-contract";
import {
  acceptParts,
  type BatchBounding,
  batchBoundingOf,
  type BatchSchedule,
  type BatchSlot,
  type EditorLevel,
  editParts,
  type EndRuleDraft,
  endRuleIssueOf,
  type EndRuleIssues,
  endRuleIssuesOf,
  endRuleOf,
  type LevelChoice,
  newBatchMinuteOf,
  partsFromPlan,
  printsBack,
  type QueryParts,
  type QueryWords,
  savedLevelOf,
  type SentWhat,
  sentWhatOf,
  setBatchItem,
  setEndRule,
  setLevel,
  setSchedule,
  variablesLevelOf,
  detectViewItem,
  withSlot,
  withWindowDays,
  writeQuery,
} from "@langwatch/monitor-contract/draft";

import { monitorApi } from "./monitor-api.ts";
import type { HeldQuery } from "./open-drafts.store.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** What monitor reads from an accepted parse; the words of an edit are read before one. */
type MonitorParse = QueryWords &
  Readonly<{
    /** Set only for a saved statement describe has not answered yet. */
    isUnread?: true;
    /** What the parse says a deterministic check would refuse in it (ADR-247). */
    deterministicIssues?: readonly string[];
    /** The evaluations the parse says the statement runs after (ADR-254). */
    runsAfter?: readonly string[];
  }>;

const NONE: readonly string[] = [];

/** A saved statement before describe draws it: no parts yet, so the words wait for the parse. */
function undrawnFor(level: EditorLevel): MonitorParse {
  return { parts: { conditions: [], variables: [] }, level, isUnread: true };
}

/** How long the end condition waits after the last edit before the server reads it. */
const END_RULE_CHECK_DELAY_MS = 400;

export type WhatToEvaluate = Readonly<{
  /** The statement as the member wrote it or the words printed it. */
  statement: string;
  /** The statement a save, Test it and the estimate send: a batch's is bounded by its window. */
  sentStatement: string;
  /** The query, its level and when it runs, as a save writes them. */
  sent: SentWhat;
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
  /** The view the last query that parsed reads: the level its variables belong to. */
  variablesLevel: EditorLevel;
  /** Whether `parts` are a query's own; false while a saved one waits for its first parse. */
  isRead: boolean;
  /** Whether the evaluation judges batches on a schedule rather than each item as it arrives. */
  isBatch: boolean;
  /** The level a save writes and the server reads. */
  savedLevel: MonitorQueryLevel;
  /** Picks a trace, a conversation or a batch; a batch keeps the item it had. */
  setLevel: (choice: LevelChoice, parts?: QueryParts) => void;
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
  /** Parts the page adds by itself, which is no edit of the member's. */
  acceptParts: (parts: QueryParts) => void;
  retry: () => void;
}>;

/** describeQuery's answer as the parse loop reads it: monitor's parse, or the refusal. */
function translateDescribeAnswer({
  answer,
  level,
  shownAt,
}: {
  answer: MonitorQueryDescription | undefined;
  /** The view the statement reads. */
  level: EditorLevel;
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
      level,
      deterministicIssues: (answer.deterministicIssues ?? []).map((issue) => issue.message),
      runsAfter: monitorRunsAfterOf(answer.matchPlan),
    },
  };
}

/** monitor.describeQuery for one statement, as the parse loop reads an answer. */
function useMonitorDescribe({
  projectId,
  level,
  item,
  schedule,
  bounding,
}: {
  projectId: string;
  level: MonitorQueryLevel;
  item: EditorLevel;
  schedule: BatchSchedule | null;
  bounding: BatchBounding;
}): LwqlDescribeResult<MonitorParse> {
  const query = bounding.statement;
  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level, query, ...(schedule ? { schedule } : {}) },
    { enabled: query.length > 0 },
  );
  return {
    data: translateDescribeAnswer({
      answer: describe.data,
      level: detectViewItem(query) ?? item,
      shownAt: bounding.shownAt,
    }),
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

/** The query, its level and when it runs, over the draft the page holds. */
export function useWhatToEvaluate({
  projectId,
  held,
}: {
  projectId: string;
  held: HeldQuery;
}): WhatToEvaluate {
  const { edit } = held;
  const { what } = held.draft;
  const { level, isBatch, query, words, schedule, endRule } = what;
  const savedLevel = savedLevelOf(what);
  const boundingFor = (text: string): BatchBounding =>
    isBatch
      ? batchBoundingOf({ statement: text, item: level })
      : { statement: text, shownAt: (at) => at };
  const sentOf = (text: string) => boundingFor(text).statement;
  const useDescribe = (text: string) =>
    useMonitorDescribe({
      projectId,
      level: savedLevel,
      item: level,
      schedule: isBatch ? schedule : null,
      bounding: boundingFor(text),
    });
  const statement = useLwqlStatementParseOf<MonitorParse>({
    held: { statement: query, print: words && { parsed: words } },
    undrawn: undrawnFor(variablesLevelOf(what)),
    useDescribe,
    printsBack: ({ statement: text, parsed }) =>
      printsBack({ statement: sentOf(text), parts: parsed.parts, level, isBatch }),
  });
  const { parsed, accepted, isEditableInWords } = statement;
  const endConditionIssue = useEndConditionIssue({
    projectId,
    level: savedLevel,
    statement: query,
    endRule,
  });
  const shown = { parts: parsed.parts, isEditableInWords };
  const editSchedule = (to: (schedule: BatchSchedule) => BatchSchedule) =>
    edit((draft) => setSchedule({ draft, schedule: to(draft.what.schedule) }));
  const setSlot = (slot: Partial<BatchSlot>) =>
    editSchedule((now) =>
      withSlot({ schedule: now, slot, newMinute: newBatchMinuteOf(projectId) }),
    );

  return {
    statement: query,
    sentStatement: sentOf(query),
    sent: sentWhatOf(what),
    parts: parsed.parts,
    isEditableInWords,
    isBeyondWords: statement.isBeyondWords,
    check: statement.check,
    isConfirmed: statement.isConfirmed,
    deterministicIssues: accepted.deterministicIssues ?? NONE,
    runsAfter: accepted.runsAfter ?? NONE,
    level,
    variablesLevel: parsed.level,
    isRead: !parsed.isUnread,
    isBatch,
    savedLevel,
    setLevel: (choice, parts) =>
      edit((draft) =>
        parts
          ? setLevel({ draft: editParts({ draft, parts }), choice, shown: { ...shown, parts } })
          : setLevel({ draft, choice, shown }),
      ),
    setBatchItem: (item) => edit((draft) => setBatchItem({ draft, item, shown })),
    schedule,
    setBatchPeriod: (period) => setSlot({ period }),
    setBatchSlot: setSlot,
    setBatchWindowDays: (windowDays) =>
      editSchedule((now) => withWindowDays({ schedule: now, windowDays })),
    endRule,
    setEndRule: (next) => edit((draft) => setEndRule({ draft, endRule: next })),
    endRuleIssues: { ...endConditionIssue, ...definedOf(endRuleIssuesOf(endRule)) },
    writeStatement: (next) => edit((draft) => writeQuery({ draft, query: next })),
    editParts: (parts) => edit((draft) => editParts({ draft, parts })),
    acceptParts: (parts) => edit((draft) => acceptParts({ draft, parts })),
    retry: statement.retry,
  };
}

/** The issues that are set, so an unset one does not hide the server's. */
function definedOf(issues: EndRuleIssues): EndRuleIssues {
  return Object.fromEntries(Object.entries(issues).filter(([, value]) => value !== undefined));
}
