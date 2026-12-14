/**
 * The one statement behind What to evaluate: the text the Query tab edits, the parts Plain words
 * and Variables draw, and the parse monitor.describeQuery gives after a short pause. Edits made
 * in words print locally, so the sentence moves at once and the parse confirms it. ADR-235.
 */
import {
  monitorRunsAfterOf,
  type MonitorQueryDescription,
  type MonitorQueryIssue,
} from "@langwatch/monitor-contract";
import { useState } from "react";

import {
  DEFAULT_QUERY_PARTS,
  partsFromPlan,
  printStatement,
  printsBack,
  type QueryParts,
} from "../model/online-evaluation-query-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useDebouncedValue } from "./use-debounced-value.ts";

/** The pause after the last keystroke before a statement is parsed. */
export const DESCRIBE_DEBOUNCE_MS = 250;

/** Where the statement stands: written, being parsed, parsed, refused, or not answered. */
export type QueryCheck =
  | Readonly<{ status: "empty" }>
  | Readonly<{ status: "checking" }>
  | Readonly<{ status: "valid" }>
  | Readonly<{ status: "invalid"; issues: readonly MonitorQueryIssue[] }>
  | Readonly<{ status: "failed" }>;

/** The parts last drawn, the statement they were drawn for, and whether they print it back. */
type DrawnParts = Readonly<{
  statement: string;
  parts: QueryParts;
  printsBack: boolean;
  /** Whether the parse planned it on the one-minute micro-batch (ADR-246). */
  isMicrobatch?: boolean;
  /** What the parse says a deterministic check would refuse in it (ADR-247). */
  deterministicIssues?: readonly string[];
  /** The evaluations the parse says the statement runs after (ADR-249). */
  runsAfter?: readonly string[];
}>;

const NO_ISSUES: readonly string[] = [];
const NO_UPSTREAMS: readonly string[] = [];

const INITIAL: DrawnParts = {
  statement: printStatement(DEFAULT_QUERY_PARTS),
  parts: DEFAULT_QUERY_PARTS,
  printsBack: true,
};

export type WhatToEvaluate = Readonly<{
  statement: string;
  /** The parts of this statement when they are drawn, else of the last statement that parsed. */
  parts: QueryParts;
  /** Whether the parts print back this whole statement, so an edit in words keeps all of it. */
  isEditableInWords: boolean;
  /** Whether the parts are this statement's but hold less than it says (GROUP BY, comments). */
  isBeyondWords: boolean;
  check: QueryCheck;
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

/** Where the statement stands, from the parse answered for it, if any. */
function checkOf({
  statement,
  answer,
  hasFailed,
  isDrawn,
}: {
  statement: string;
  answer: MonitorQueryDescription | undefined;
  hasFailed: boolean;
  isDrawn: boolean;
}): QueryCheck {
  if (statement.trim().length === 0) return { status: "empty" };
  if (answer?.valid) return { status: "valid" };
  if (answer) return { status: "invalid", issues: answer.issues };
  if (hasFailed) return { status: "failed" };
  return isDrawn ? { status: "valid" } : { status: "checking" };
}

/** A saved statement before describe draws it: no parts yet, so the words wait for the parse. */
const UNDRAWN: DrawnParts = {
  statement: "",
  parts: { conditions: [], variables: [] },
  printsBack: false,
};

export function useWhatToEvaluate({
  projectId,
  initialStatement,
}: {
  projectId: string;
  /** The saved statement an edit starts from; absent, a new evaluation's default. */
  initialStatement?: string | undefined;
}): WhatToEvaluate {
  const isNew = initialStatement === undefined;
  const [statement, setStatement] = useState(initialStatement ?? INITIAL.statement);
  const [drawn, setDrawn] = useState<DrawnParts>(isNew ? INITIAL : UNDRAWN);
  const [accepted, setAccepted] = useState<DrawnParts>(isNew ? INITIAL : UNDRAWN);
  const debounced = useDebouncedValue({ value: statement, delayMs: DESCRIBE_DEBOUNCE_MS });
  const query = debounced.trim();

  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level: "trace", query },
    { enabled: query.length > 0 },
  );

  const isAnswerForStatement =
    debounced === statement && !describe.isFetching && describe.data !== undefined;
  const answer = isAnswerForStatement ? describe.data : undefined;
  if (answer?.valid && (accepted.statement !== statement || drawn.statement !== statement)) {
    const parts = partsFromPlan(answer.matchPlan);
    const parsed = {
      statement,
      parts,
      printsBack: printsBack({ statement, parts }),
      isMicrobatch: answer.matchPlan.mode === "microbatch",
      deterministicIssues: (answer.deterministicIssues ?? []).map((issue) => issue.message),
      runsAfter: monitorRunsAfterOf(answer.matchPlan),
    };
    if (accepted.statement !== statement) setAccepted(parsed);
    if (drawn.statement !== statement) setDrawn(parsed);
  }

  const isDrawn = drawn.statement === statement;
  const check = checkOf({
    statement,
    answer,
    hasFailed: debounced === statement && describe.isError && !describe.isFetching,
    isDrawn,
  });

  return {
    statement,
    parts: isDrawn ? drawn.parts : accepted.parts,
    isEditableInWords: isDrawn && drawn.printsBack,
    isBeyondWords: isDrawn && !drawn.printsBack,
    check,
    isConfirmed: answer?.valid === true,
    isMicrobatch: accepted.isMicrobatch === true,
    deterministicIssues: accepted.deterministicIssues ?? NO_ISSUES,
    runsAfter: accepted.runsAfter ?? NO_UPSTREAMS,
    writeStatement: setStatement,
    editParts: (parts) => {
      const printed = printStatement(parts);
      setStatement(printed);
      setDrawn({ statement: printed, parts, printsBack: true });
    },
    retry: () => {
      void describe.refetch();
    },
  };
}
