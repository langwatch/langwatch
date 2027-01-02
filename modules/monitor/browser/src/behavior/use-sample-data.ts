/**
 * Sample data under Your traces: a few made-up rows from the project's fast model, edited and
 * judged as typed rows are. They live in the page alone and are never stored as traces.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { useRef, useState } from "react";

import {
  type JudgeTestAnswers,
  type JudgeTestRow,
  type RowEdits,
  sentRowOf,
  withRowEdit,
  withRowEdits,
} from "../model/judge-test-rows.ts";
import { monitorApi } from "./monitor-api.ts";
import { useJudgeTest } from "./use-judge-test.ts";
import { judgeTestDraftOf, type StartInput } from "./use-online-evaluation-test.ts";

/** What the panel lists: the member's traces, or the sample rows in their place. */
type Shown = "traces" | "sample";

/** The unsaved evaluator alone, as rows that hold their own variables run it. */
function rowDraftOf({ write, evaluatorId, workflowId, examplesOf }: StartInput) {
  return {
    ...judgeTestDraftOf({ write, evaluatorId }),
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(examplesOf ? { examplesOf } : {}),
  };
}

export function useSampleData({
  projectId,
  draft: input,
  variables,
  judgedOn,
}: {
  projectId: string;
  draft: StartInput;
  /** The variables the evaluation reads, the only ones a row holds. */
  variables: readonly string[];
  /** What the evaluation judges on, which says what a good and a bad row look like. */
  judgedOn: string;
}) {
  const [shown, setShown] = useState<Shown>("traces");
  const [made, setMade] = useState<readonly JudgeTestRow[]>([]);
  const [edits, setEdits] = useState<RowEdits>({});
  const [answers, setAnswers] = useState<JudgeTestAnswers>({});
  const latest = useRef(0);
  const making = monitorApi.evaluations.generateOnlineEvaluationSampleRows.useMutation();
  const test = useJudgeTest({ projectId, answers, onAnswers: setAnswers });
  const draft = rowDraftOf(input);

  const make = async () => {
    const attempt = ++latest.current;
    setShown("sample");
    setMade([]);
    try {
      const { rows } = await making.mutateAsync({
        projectId,
        level: input.level ?? "trace",
        variables: [...variables],
        judgedOn: judgedOn.slice(0, 20_000),
        query: input.statement.trim().slice(0, 20_000),
      });
      if (attempt !== latest.current) return;
      setEdits({});
      setAnswers({});
      setMade(rows.map(({ id, variables: values }) => ({ id, values, expected: "" })));
    } catch {
      // The mutation holds the refusal, which the panel shows.
    }
  };

  const rows = withRowEdits({ rows: made, edits });
  const sentOf = (row: JudgeTestRow) => sentRowOf({ row, variables });
  const run = (only: readonly JudgeTestRow[] = rows) =>
    void test.run({ draft, rows: only.map(sentOf) });

  return {
    isShown: shown === "sample",
    show: setShown,
    make: () => void make(),
    isMaking: making.isPending,
    makeError: making.isError ? making.error : undefined,
    rows: rows.map((row) => ({
      row,
      answer: test.answerOf({ draft, sent: sentOf(row) }),
      isRunning: test.running.has(row.id),
    })),
    edit: (cell: { rowId: string; variable?: string; text: string }) =>
      setEdits((held) => withRowEdit({ edits: held, ...cell })),
    run,
    isRunning: test.isRunning,
    runError: test.error,
    totals: test.totals,
  };
}

export type SampleData = ReturnType<typeof useSampleData>;
