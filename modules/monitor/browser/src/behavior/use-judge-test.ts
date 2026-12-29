/**
 * Test it on an evaluator's page: the unsaved evaluator run on the rows shown, a few requests at a
 * time. An answer stays on its row, stale once the row or the judge changes. Nothing is reported.
 */
import type { EvaluatorTestInput } from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import {
  answerKeyOf,
  type JudgeTestAnswer,
  type JudgeTestAnswers,
  type JudgeTestResultRow,
} from "../model/judge-test-rows.ts";
import { monitorApi } from "./monitor-api.ts";
import { runInRequests } from "./use-online-evaluation-test.ts";

type Draft = EvaluatorTestInput["draft"];
type SentRow = EvaluatorTestInput["rows"][number];

/** What the last finished run took; a cost not known or not theirs to see is null. */
export type JudgeTestTotals = Readonly<{
  costUsd: number | null;
  seconds: number;
  /** A call still running when the test stopped may add to the cost. */
  hasLateCosts: boolean;
}>;

/** An answer on its row, and whether the row or the judge changed since. */
export type ShownAnswer = JudgeTestAnswer & Readonly<{ isStale: boolean }>;

/** The answers with one more; what the row answered before is kept to compare with. */
function withAnswer({
  answers,
  key,
  result,
}: {
  answers: JudgeTestAnswers;
  key: string;
  result: JudgeTestResultRow;
}): JudgeTestAnswers {
  const previous = answers[result.rowId]?.result;
  return { ...answers, [result.rowId]: { key, result, previous } };
}

/** The costs of a run's requests as one: one that is null leaves the total null. */
function costOf(costs: readonly (number | null)[]): number | null {
  if (costs.length === 0 || costs.includes(null)) return null;
  return costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
}

/** The answers with every row of a finished request, each under the row and draft it was run on. */
function withAnswers({
  answers,
  draft,
  sent,
  results,
}: {
  answers: JudgeTestAnswers;
  draft: Draft;
  sent: readonly SentRow[];
  results: readonly JudgeTestResultRow[];
}): JudgeTestAnswers {
  const keys = new Map(sent.map((row) => [row.id, answerKeyOf({ sent: row, draft })]));
  return results.reduce(
    (held, result) => withAnswer({ answers: held, key: keys.get(result.rowId) ?? "", result }),
    answers,
  );
}

function withoutRows({
  running,
  rows,
}: {
  running: ReadonlySet<string>;
  rows: readonly SentRow[];
}): ReadonlySet<string> {
  const done = new Set(rows.map(({ id }) => id));
  return new Set([...running].filter((id) => !done.has(id)));
}

type TestResult = Readonly<{
  rows: readonly JudgeTestResultRow[];
  totalCostUsd: number | null;
  hasLateCosts: boolean;
}>;

/** Runs the rows a request at a time, telling what each answered while the run is current. */
async function runRows({
  rows,
  isCurrent,
  send,
  onAnswered,
  onFailed,
  onSettled,
}: {
  rows: readonly SentRow[];
  isCurrent: () => boolean;
  send: (rows: readonly SentRow[]) => Promise<TestResult>;
  onAnswered: (sent: readonly SentRow[], result: TestResult) => void;
  onFailed: (failure: unknown) => void;
  onSettled: (sent: readonly SentRow[]) => void;
}): Promise<readonly TestResult[]> {
  const results: TestResult[] = [];
  await runInRequests({
    rows,
    isCurrent,
    run: async (chunk) => {
      const outcome = await send(chunk).then(
        (result) => ({ result }),
        (failure: unknown) => ({ failure }),
      );
      if (!isCurrent()) return;
      if ("result" in outcome) {
        results.push(outcome.result);
        onAnswered(chunk, outcome.result);
      } else {
        onFailed(outcome.failure);
      }
      onSettled(chunk);
    },
  });
  return results;
}

export function useJudgeTest({
  projectId,
  answers,
  onAnswers,
}: {
  projectId: string;
  /** The answers so far, held by the page. */
  answers: JudgeTestAnswers;
  onAnswers: (change: (held: JudgeTestAnswers) => JudgeTestAnswers) => void;
}) {
  const test = monitorApi.evaluations.testEvaluator.useMutation();
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<unknown>(undefined);
  const [totals, setTotals] = useState<JudgeTestTotals | undefined>(undefined);
  const latest = useRef(0);

  const run = async ({ draft, rows }: { draft: Draft; rows: readonly SentRow[] }) => {
    const attempt = ++latest.current;
    const isCurrent = () => attempt === latest.current;
    const startedAt = performance.now();
    setError(undefined);
    setTotals(undefined);
    setRunning(new Set(rows.map(({ id }) => id)));
    const results = await runRows({
      rows,
      isCurrent,
      send: (chunk) => test.mutateAsync({ projectId, draft, rows: [...chunk] }),
      onAnswered: (sent, { rows: answered }) =>
        onAnswers((held) => withAnswers({ answers: held, draft, sent, results: answered })),
      onFailed: setError,
      onSettled: (sent) => setRunning((current) => withoutRows({ running: current, rows: sent })),
    });
    if (!isCurrent() || results.length === 0) return;
    setTotals({
      costUsd: costOf(results.map(({ totalCostUsd }) => totalCostUsd)),
      seconds: (performance.now() - startedAt) / 1000,
      hasLateCosts: results.some((result) => result.hasLateCosts),
    });
  };

  /** The row's answer, if it was run. */
  const answerOf = ({ draft, sent }: { draft: Draft; sent: SentRow }): ShownAnswer | undefined => {
    const answer = Object.hasOwn(answers, sent.id) ? answers[sent.id] : undefined;
    return answer && { ...answer, isStale: answer.key !== answerKeyOf({ sent, draft }) };
  };

  return { run, answerOf, running, error, totals, isRunning: running.size > 0 };
}
