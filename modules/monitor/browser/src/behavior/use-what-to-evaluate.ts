/**
 * The one statement behind What to evaluate (Query text, Plain words and Variables parts, the
 * describeQuery parse after a pause), the level it runs at and when a conversation ends.
 * ADR-235, ADR-260.
 */
import {
  useLwqlStatementParse,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
  type StatementCheckLike,
} from "@langwatch/analytics-client";
import {
  monitorQueryLevelOf,
  monitorRunsAfterOf,
  type MonitorQueryDescription,
} from "@langwatch/monitor-contract";
import { useRef, useState } from "react";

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
  partsForLevel,
  partsFromPlan,
  printStatement,
  printsBack,
  type EditorLevel,
  type QueryParts,
} from "../model/online-evaluation-query-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** What monitor reads from an accepted parse. */
type MonitorParse = Readonly<{
  parts: QueryParts;
  /** Whether the parse planned it on the one-minute micro-batch (ADR-246). */
  isMicrobatch: boolean;
  /** What the parse says a deterministic check would refuse in it (ADR-247). */
  deterministicIssues: readonly string[];
  /** The evaluations the parse says the statement runs after (ADR-254). */
  runsAfter: readonly string[];
}>;

function initialFor(level: EditorLevel) {
  const parts = defaultPartsFor(level);
  return {
    statement: printStatement(parts, level),
    parsed: {
      parts,
      isMicrobatch: false,
      deterministicIssues: [],
      runsAfter: [],
    } satisfies MonitorParse,
  };
}

/** A saved statement before describe draws it: no parts yet, so the words wait for the parse. */
const UNDRAWN: MonitorParse = {
  parts: { conditions: [], variables: [] },
  isMicrobatch: false,
  deterministicIssues: [],
  runsAfter: [],
};

/** How long the end condition waits after the last edit before the server reads it. */
const END_RULE_CHECK_DELAY_MS = 400;

export type WhatToEvaluate = Readonly<{
  statement: string;
  /** The parts of this statement when they are drawn, else of the last statement that parsed. */
  parts: QueryParts;
  /** Whether the parts print back this whole statement, so an edit in words keeps all of it. */
  isEditableInWords: boolean;
  /** Whether the parts are this statement's but hold less than it says (GROUP BY, comments). */
  isBeyondWords: boolean;
  check: StatementCheckLike;
  /** Whether describe has accepted this very statement; nothing is counted before that. */
  isConfirmed: boolean;
  /** Whether the last statement that parsed runs on the one-minute micro-batch (ADR-246). */
  isMicrobatch: boolean;
  /** What a deterministic check would refuse in the last statement that parsed (ADR-247). */
  deterministicIssues: readonly string[];
  /** The evaluations the last statement that parsed runs after, as the server reads it. */
  runsAfter: readonly string[];
  /** The level the statement is written for: a trace or a conversation. */
  level: EditorLevel;
  setLevel: (level: EditorLevel) => void;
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
function translateDescribeAnswer(
  answer: MonitorQueryDescription | undefined,
): LwqlStatementAnswer<MonitorParse> | undefined {
  if (answer === undefined) return undefined;
  if (!answer.valid) return { valid: false, issues: answer.issues };
  return {
    valid: true,
    parsed: {
      parts: partsFromPlan(answer.matchPlan),
      isMicrobatch: answer.matchPlan.mode === "microbatch",
      deterministicIssues: (answer.deterministicIssues ?? []).map((issue) => issue.message),
      runsAfter: monitorRunsAfterOf(answer.matchPlan),
    },
  };
}

/** monitor.describeQuery for one statement, as the parse loop reads an answer. */
function useMonitorDescribe({
  projectId,
  level,
  query,
}: {
  projectId: string;
  level: EditorLevel;
  query: string;
}): LwqlDescribeResult<MonitorParse> {
  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level, query },
    { enabled: query.length > 0 },
  );
  return {
    data: translateDescribeAnswer(describe.data),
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
  level: EditorLevel;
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

export function useWhatToEvaluate({
  projectId,
  initialStatement,
  initialLevel,
  initialEndRule,
}: {
  projectId: string;
  /** The saved statement an edit starts from; absent, a new evaluation's default. */
  initialStatement?: string | undefined;
  /** The level as stored, such as `thread`; absent, a trace. */
  initialLevel?: string | undefined;
  /** The end rule as stored. */
  initialEndRule?: unknown;
}): WhatToEvaluate {
  const [level, setLevelState] = useState<EditorLevel>(() =>
    monitorQueryLevelOf(initialLevel ?? "trace") === "conversation" ? "conversation" : "trace",
  );
  const [endRule, setEndRule] = useState<EndRuleDraft>(() =>
    initialEndRule === undefined || initialEndRule === null
      ? DEFAULT_END_RULE
      : endRuleDraftOf(initialEndRule),
  );
  // Switching back to a level brings back the statement it had, as written.
  const remembered = useRef<Partial<Record<EditorLevel, string>>>({});
  const useDescribe = (query: string) => useMonitorDescribe({ projectId, level, query });
  const statement = useLwqlStatementParse<MonitorParse>({
    initialStatement,
    initial: initialFor(level),
    undrawn: UNDRAWN,
    useDescribe,
    printsBack: ({ statement: text, parsed }) =>
      printsBack({ statement: text, parts: parsed.parts, level }),
  });
  const endConditionIssue = useEndConditionIssue({
    projectId,
    level,
    statement: statement.statement,
    endRule,
  });

  const setLevel = (next: EditorLevel) => {
    if (next === level) return;
    remembered.current[level] = statement.statement;
    setLevelState(next);
    const kept = remembered.current[next];
    if (kept !== undefined) {
      statement.writeStatement(kept);
      return;
    }
    const parts = statement.isEditableInWords
      ? partsForLevel({ parts: statement.parsed.parts, level: next })
      : defaultPartsFor(next);
    statement.editParsed({
      parsed: { ...statement.parsed, parts },
      statement: printStatement(parts, next),
    });
  };

  return {
    statement: statement.statement,
    parts: statement.parsed.parts,
    isEditableInWords: statement.isEditableInWords,
    isBeyondWords: statement.isBeyondWords,
    check: statement.check,
    isConfirmed: statement.isConfirmed,
    isMicrobatch: statement.accepted.isMicrobatch,
    deterministicIssues: statement.accepted.deterministicIssues,
    runsAfter: statement.accepted.runsAfter,
    level,
    setLevel,
    endRule,
    setEndRule,
    endRuleIssues: { ...endConditionIssue, ...definedOf(endRuleIssuesOf(endRule)) },
    writeStatement: statement.writeStatement,
    editParts: (parts) =>
      statement.editParsed({
        parsed: { ...statement.parsed, parts },
        statement: printStatement(parts, level),
      }),
    retry: statement.retry,
  };
}

/** The issues that are set, so an unset one does not hide the server's. */
function definedOf(issues: EndRuleIssues): EndRuleIssues {
  return Object.fromEntries(Object.entries(issues).filter(([, value]) => value !== undefined));
}
