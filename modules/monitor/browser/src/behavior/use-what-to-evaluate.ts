/**
 * The one statement behind What to evaluate: the text the Query tab edits, the parts Plain words
 * and Variables draw, and the parse monitor.describeQuery gives after a short pause, run by
 * analytics' parse-per-pause loop. ADR-235.
 */
import {
  useLwqlStatementParse,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
  type StatementCheckLike,
} from "@langwatch/analytics-client";
import { monitorRunsAfterOf, type MonitorQueryDescription } from "@langwatch/monitor-contract";

import {
  DEFAULT_QUERY_PARTS,
  partsFromPlan,
  printStatement,
  printsBack,
  type QueryParts,
} from "../model/online-evaluation-query-words.ts";
import { monitorApi } from "./monitor-api.ts";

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

const INITIAL = {
  statement: printStatement(DEFAULT_QUERY_PARTS),
  parsed: {
    parts: DEFAULT_QUERY_PARTS,
    isMicrobatch: false,
    deterministicIssues: [],
    runsAfter: [],
  } satisfies MonitorParse,
};

/** A saved statement before describe draws it: no parts yet, so the words wait for the parse. */
const UNDRAWN: MonitorParse = {
  parts: { conditions: [], variables: [] },
  isMicrobatch: false,
  deterministicIssues: [],
  runsAfter: [],
};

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
  query,
}: {
  projectId: string;
  query: string;
}): LwqlDescribeResult<MonitorParse> {
  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level: "trace", query },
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

export function useWhatToEvaluate({
  projectId,
  initialStatement,
}: {
  projectId: string;
  /** The saved statement an edit starts from; absent, a new evaluation's default. */
  initialStatement?: string | undefined;
}): WhatToEvaluate {
  const useDescribe = (query: string) => useMonitorDescribe({ projectId, query });
  const statement = useLwqlStatementParse<MonitorParse>({
    initialStatement,
    initial: INITIAL,
    undrawn: UNDRAWN,
    useDescribe,
    printsBack: ({ statement: text, parsed }) =>
      printsBack({ statement: text, parts: parsed.parts }),
  });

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
    writeStatement: statement.writeStatement,
    editParts: (parts) =>
      statement.editParsed({
        parsed: { ...statement.parsed, parts },
        statement: printStatement(parts),
      }),
    retry: statement.retry,
  };
}
