/**
 * The one statement behind What to evaluate: the text the Query tab edits, the parts Plain words
 * and Variables draw, and the parse monitor.describeQuery gives after a short pause. Edits made
 * in words print locally, so the sentence moves at once and the parse confirms it. ADR-235.
 */
import type { MonitorQueryDescription, MonitorQueryIssue } from "@langwatch/monitor-contract";
import { useState } from "react";

import {
  DEFAULT_QUERY_PARTS,
  partsFromPlan,
  printStatement,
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

type DrawnParts = Readonly<{ statement: string; parts: QueryParts }>;

const INITIAL: DrawnParts = {
  statement: printStatement(DEFAULT_QUERY_PARTS),
  parts: DEFAULT_QUERY_PARTS,
};

export type WhatToEvaluate = Readonly<{
  statement: string;
  /** The parts last drawn: of this statement, or of the last one that parsed. */
  parts: QueryParts;
  /** Whether the parts are this statement's, so an edit in words keeps everything typed. */
  isEditableInWords: boolean;
  check: QueryCheck;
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

export function useWhatToEvaluate({ projectId }: { projectId: string }): WhatToEvaluate {
  const [statement, setStatement] = useState(INITIAL.statement);
  const [drawn, setDrawn] = useState<DrawnParts>(INITIAL);
  const debounced = useDebouncedValue({ value: statement, delayMs: DESCRIBE_DEBOUNCE_MS });
  const query = debounced.trim();

  const describe = monitorApi.monitors.describeQuery.useQuery(
    { projectId, level: "trace", query },
    { enabled: query.length > 0 },
  );

  const isAnswerForStatement =
    debounced === statement && !describe.isFetching && describe.data !== undefined;
  const answer = isAnswerForStatement ? describe.data : undefined;
  if (answer?.valid && drawn.statement !== statement) {
    setDrawn({ statement, parts: partsFromPlan(answer.matchPlan) });
  }

  const check = checkOf({
    statement,
    answer,
    hasFailed: debounced === statement && describe.isError && !describe.isFetching,
    isDrawn: drawn.statement === statement,
  });

  return {
    statement,
    parts: drawn.parts,
    isEditableInWords: drawn.statement === statement,
    check,
    writeStatement: setStatement,
    editParts: (parts) => {
      const printed = printStatement(parts);
      setStatement(printed);
      setDrawn({ statement: printed, parts });
    },
    retry: () => {
      void describe.refetch();
    },
  };
}
