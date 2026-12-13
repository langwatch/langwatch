/**
 * Test it: the unsaved online evaluation run on traces of the last 7 days its query matches,
 * through evaluations.testOnlineEvaluation, either all at once or one listed trace at a time.
 * Nothing is reported; each priced call is an EVALUATION_TEST cost row (ADR-244).
 */
import type {
  OnlineEvaluationTestInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import type { JudgeWrite } from "../model/online-evaluation-judge.ts";
import { TEST_TRACE_LIMIT } from "../model/online-evaluation-test-gate.ts";
import { monitorApi } from "./monitor-api.ts";

export type TestRun =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "running" }>
  | Readonly<{ status: "done"; result: OnlineEvaluationTestResult }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** One listed trace run on its own. */
export type RowRun =
  | Readonly<{ status: "running" }>
  | Readonly<{ status: "done"; trace: OnlineEvaluationTestTrace | undefined }>
  | Readonly<{ status: "failed"; error: unknown }>;

type Draft = Readonly<{ statement: string; write: JudgeWrite }>;

type StartInput = Draft &
  Readonly<{
    savedCodeEvaluatorId: string | undefined;
    /** The saved version the editor shows, so the test runs the code on screen. */
    savedCodeVersion?: number | undefined;
  }>;

function testInputOf({
  projectId,
  input,
  traceIds,
}: {
  projectId: string;
  input: StartInput;
  traceIds?: readonly string[];
}): OnlineEvaluationTestInput {
  const { statement, write, savedCodeEvaluatorId, savedCodeVersion } = input;
  const isCode = write.type === "code";
  return {
    projectId,
    limit: TEST_TRACE_LIMIT,
    ...(traceIds ? { traceIds: [...traceIds] } : {}),
    draft: {
      level: "trace",
      query: statement.trim(),
      evaluatorType: isCode ? `code/${savedCodeEvaluatorId ?? ""}` : write.evaluatorType,
      settings: write.settings,
      engine: write.engine,
      ...(isCode && savedCodeVersion !== undefined ? { evaluatorVersion: savedCodeVersion } : {}),
    },
  };
}

function draftKeyOf({ statement, write }: Draft): string {
  return JSON.stringify({ statement: statement.trim(), write });
}

/** Listed traces run one at a time; every run of an older draft is dropped. */
function useRowRuns({
  call,
}: {
  call: (input: StartInput, traceIds: readonly string[]) => Promise<OnlineEvaluationTestResult>;
}) {
  const [rowsFor, setRowsFor] = useState<string | undefined>(undefined);
  const [rows, setRows] = useState<Readonly<Record<string, RowRun>>>({});
  const set = (traceId: string, row: RowRun) =>
    setRows((current) => ({ ...current, [traceId]: row }));

  const startOne = async (input: StartInput & { traceId: string }) => {
    const key = draftKeyOf(input);
    if (rowsFor !== key) {
      setRowsFor(key);
      setRows({ [input.traceId]: { status: "running" } });
    } else {
      set(input.traceId, { status: "running" });
    }
    try {
      const result = await call(input, [input.traceId]);
      const trace = result.traces.find((one) => one.traceId === input.traceId);
      set(input.traceId, { status: "done", trace });
    } catch (error) {
      set(input.traceId, { status: "failed", error });
    }
  };
  const clear = () => {
    setRowsFor(undefined);
    setRows({});
  };
  const rowsOf = (draft: Draft): Readonly<Record<string, RowRun>> =>
    rowsFor === draftKeyOf(draft) ? rows : {};
  return { startOne, clear, rowsOf };
}

export function useOnlineEvaluationTest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<TestRun>({ status: "idle" });
  // The draft the shown run tested; a run for an older draft is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const test = monitorApi.evaluations.testOnlineEvaluation.useMutation();
  const call = (input: StartInput, traceIds?: readonly string[]) =>
    test.mutateAsync(testInputOf({ projectId, input, traceIds }));
  const rows = useRowRuns({ call });

  const start = async (input: StartInput) => {
    const attempt = ++latest.current;
    setRanFor(draftKeyOf(input));
    rows.clear();
    setRun({ status: "running" });
    try {
      const result = await call(input);
      if (attempt === latest.current) setRun({ status: "done", result });
    } catch (error) {
      if (attempt === latest.current) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft changed since it started. */
  const runFor = (draft: Draft): TestRun =>
    ranFor === draftKeyOf(draft) ? run : { status: "idle" };

  return { runFor, rowsOf: rows.rowsOf, start, startOne: rows.startOne };
}
