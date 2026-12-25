/**
 * Test it on an evaluator's page: the unsaved evaluator run on the rows shown, a few requests at a
 * time. An answer stays on its row, stale once the row or the judge changes. Nothing is reported.
 */
import type { EvaluatorTestInput } from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import {
  answerKeyOf,
  type JudgeTestAnswer,
  type JudgeTestResultRow,
} from "../model/judge-test-rows.ts";
import { monitorApi } from "./monitor-api.ts";
import { runInRequests } from "./use-online-evaluation-test.ts";

type Draft = EvaluatorTestInput["draft"];
type SentRow = EvaluatorTestInput["rows"][number];
type Answers = Readonly<Record<string, JudgeTestAnswer>>;

/** What the last finished run took; a cost the member may not see is null. */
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
  answers: Answers;
  key: string;
  result: JudgeTestResultRow;
}): Answers {
  const previous = answers[result.rowId]?.result;
  return { ...answers, [result.rowId]: { key, result, previous } };
}

/** The costs of a run's requests as one: a single hidden cost hides them all. */
function costOf(costs: readonly (number | null)[]): number | null {
  if (costs.length === 0 || costs.includes(null)) return null;
  return costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
}

export function useJudgeTest({ projectId }: { projectId: string }) {
  const test = monitorApi.evaluations.testEvaluator.useMutation();
  const [answers, setAnswers] = useState<Answers>({});
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<unknown>(undefined);
  const [totals, setTotals] = useState<JudgeTestTotals | undefined>(undefined);
  const latest = useRef(0);

  const run = async ({ draft, rows }: { draft: Draft; rows: readonly SentRow[] }) => {
    const attempt = ++latest.current;
    const isCurrent = () => attempt === latest.current;
    const startedAt = performance.now();
    const costs: (number | null)[] = [];
    let hasLateCosts = false;
    setError(undefined);
    setTotals(undefined);
    setRunning(new Set(rows.map(({ id }) => id)));
    await runInRequests({
      rows,
      isCurrent,
      run: async (chunk) => {
        try {
          const result = await test.mutateAsync({ projectId, draft, rows: [...chunk] });
          if (!isCurrent()) return;
          costs.push(result.totalCostUsd);
          hasLateCosts ||= result.hasLateCosts;
          const keys = new Map(chunk.map((sent) => [sent.id, answerKeyOf({ sent, draft })]));
          setAnswers((current) =>
            result.rows.reduce<Answers>(
              (held, row) =>
                withAnswer({ answers: held, key: keys.get(row.rowId) ?? "", result: row }),
              current,
            ),
          );
        } catch (failure) {
          if (isCurrent()) setError(failure);
        } finally {
          if (isCurrent()) {
            const done = new Set(chunk.map(({ id }) => id));
            setRunning((current) => new Set([...current].filter((id) => !done.has(id))));
          }
        }
      },
    });
    if (!isCurrent() || costs.length === 0) return;
    const seconds = (performance.now() - startedAt) / 1000;
    setTotals({ costUsd: costOf(costs), seconds, hasLateCosts });
  };

  /** The row's answer, if it was run. */
  const answerOf = ({
    draft,
    sent,
  }: {
    draft: Draft;
    sent: SentRow;
  }): ShownAnswer | undefined => {
    const answer = Object.hasOwn(answers, sent.id) ? answers[sent.id] : undefined;
    return answer && { ...answer, isStale: answer.key !== answerKeyOf({ sent, draft }) };
  };

  return { run, answerOf, running, error, totals, isRunning: running.size > 0 };
}
