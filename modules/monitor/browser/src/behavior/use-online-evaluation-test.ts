/**
 * Test it: the unsaved online evaluation run on a few traces of the last 7 days its query
 * matches, through evaluations.testOnlineEvaluation. Nothing is reported; each priced call is an
 * EVALUATION_TEST cost row (ADR-244).
 */
import type { OnlineEvaluationTestResult } from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import type { JudgeWrite } from "../model/online-evaluation-judge.ts";
import { monitorApi } from "./monitor-api.ts";

/** How many traces one press of Run tests on. */
export const TEST_TRACE_LIMIT = 5;

export type TestRun =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "running" }>
  | Readonly<{ status: "done"; result: OnlineEvaluationTestResult }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** Why Run cannot start yet, in words the panel shows; undefined when it can. */
export function testBlockedReason({
  isQueryConfirmed,
  hasJudgeIssues,
  write,
  savedCodeEvaluatorId,
  isCodeChanged,
}: {
  isQueryConfirmed: boolean;
  hasJudgeIssues: boolean;
  write: JudgeWrite;
  savedCodeEvaluatorId: string | undefined;
  isCodeChanged: boolean;
}): string | undefined {
  if (!isQueryConfirmed) return "Test it runs once the query parses.";
  if (hasJudgeIssues) return "Finish How to judge to test it.";
  if (write.type === "code" && !savedCodeEvaluatorId) {
    return "Code runs from a saved version. Save the evaluation to test its code.";
  }
  if (write.type === "code" && isCodeChanged) {
    return "Code runs from a saved version. Save your changes to test them.";
  }
  return undefined;
}

export function useOnlineEvaluationTest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<TestRun>({ status: "idle" });
  // The draft the shown run tested; a run for an older draft is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const test = monitorApi.evaluations.testOnlineEvaluation.useMutation();

  const start = async ({
    statement,
    write,
    savedCodeEvaluatorId,
    savedCodeVersion,
  }: {
    statement: string;
    write: JudgeWrite;
    savedCodeEvaluatorId: string | undefined;
    /** The saved version the editor shows, so the test runs the code on screen. */
    savedCodeVersion?: number | undefined;
  }) => {
    const attempt = ++latest.current;
    setRanFor(draftKeyOf({ statement, write }));
    setRun({ status: "running" });
    try {
      const result = await test.mutateAsync({
        projectId,
        limit: TEST_TRACE_LIMIT,
        draft: {
          level: "trace",
          query: statement.trim(),
          evaluatorType:
            write.type === "code" ? `code/${savedCodeEvaluatorId ?? ""}` : write.evaluatorType,
          settings: write.settings,
          engine: write.engine,
          ...(write.type === "code" && savedCodeVersion !== undefined
            ? { evaluatorVersion: savedCodeVersion }
            : {}),
        },
      });
      if (attempt === latest.current) setRun({ status: "done", result });
    } catch (error) {
      if (attempt === latest.current) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft changed since it started. */
  const runFor = (draft: { statement: string; write: JudgeWrite }): TestRun =>
    ranFor === draftKeyOf(draft) ? run : { status: "idle" };

  return { runFor, start };
}

function draftKeyOf({ statement, write }: { statement: string; write: JudgeWrite }): string {
  return JSON.stringify({ statement: statement.trim(), write });
}
