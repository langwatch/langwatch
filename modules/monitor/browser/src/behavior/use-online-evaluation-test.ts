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
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";
import { useRef, useState } from "react";

import type { BatchSchedule } from "../model/online-evaluation-batch.ts";
import type { JudgeWrite } from "../model/online-evaluation-judge.ts";
import type { OwnInputs } from "../model/online-evaluation-own-inputs.ts";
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
  | Readonly<{
      status: "done";
      trace: OnlineEvaluationTestTrace;
      /** A call still running when the test stopped may add to the cost. */
      hasLateCosts: boolean;
    }>
  | Readonly<{ status: "failed"; error: unknown }>
  /** The query no longer matches the trace, so the test left it out. */
  | Readonly<{ status: "gone" }>;

/**
 * The level a draft is tested at: a conversation-level draft judges recent conversations, a batch
 * the latest closed window of its schedule.
 */
type Draft = Readonly<{
  statement: string;
  write: JudgeWrite;
  level?: MonitorQueryLevel;
  schedule?: BatchSchedule | undefined;
  /** The saved mappings the judge reads when the query selects no variable (ADR-274). */
  mappings?: OwnInputs["mappings"] | undefined;
}>;

type StartInput = Draft &
  Readonly<{
    savedCodeEvaluatorId: string | undefined;
    /** The saved version the editor shows, so the test runs the code on screen. */
    savedCodeVersion?: number | undefined;
  }>;

/** The listed traces a test runs on, and at conversation level the conversations they end. */
type TestSelection = Readonly<{ traceIds: readonly string[]; conversationIds?: readonly string[] }>;

function testInputOf({
  projectId,
  input,
  selection,
}: {
  projectId: string;
  input: StartInput;
  selection?: TestSelection;
}): OnlineEvaluationTestInput {
  const { statement, write, savedCodeEvaluatorId, savedCodeVersion, level = "trace" } = input;
  const schedule = level === "batch" ? input.schedule : undefined;
  const isCode = write.type === "code";
  return {
    projectId,
    limit: TEST_TRACE_LIMIT,
    ...(selection ? { traceIds: [...selection.traceIds] } : {}),
    ...(selection?.conversationIds?.length
      ? { conversationIds: [...selection.conversationIds] }
      : {}),
    draft: {
      level,
      query: statement.trim(),
      evaluatorType: isCode ? `code/${savedCodeEvaluatorId ?? ""}` : write.evaluatorType,
      settings: write.settings,
      engine: write.engine,
      ...(isCode && savedCodeVersion !== undefined ? { evaluatorVersion: savedCodeVersion } : {}),
      ...(schedule ? { schedule } : {}),
      ...(input.mappings === undefined ? {} : { mappings: input.mappings }),
    },
  };
}

/** One listed row as a test's selection: its trace, and the conversation it ends if any. */
function selectionOf(row: { traceId: string; conversationId?: string }): TestSelection {
  return {
    traceIds: [row.traceId],
    ...(row.conversationId === undefined ? {} : { conversationIds: [row.conversationId] }),
  };
}

function draftKeyOf({ statement, write, level = "trace", schedule }: Draft): string {
  return JSON.stringify({
    statement: statement.trim(),
    write,
    level,
    schedule: level === "batch" ? schedule : undefined,
  });
}

/**
 * Listed traces run one at a time. Rows belong to one draft; a new draft or a clear starts a new
 * generation, and an answer from an older generation is dropped rather than shown under this one.
 */
function useRowRuns({
  call,
}: {
  call: (input: StartInput, selection: TestSelection) => Promise<OnlineEvaluationTestResult>;
}) {
  const [rowsFor, setRowsFor] = useState<string | undefined>(undefined);
  const [rows, setRows] = useState<Readonly<Record<string, RowRun>>>({});
  const owner = useRef<{ key: string | undefined; generation: number }>({
    key: undefined,
    generation: 0,
  });
  const set = (traceId: string, row: RowRun) =>
    setRows((current) => ({ ...current, [traceId]: row }));

  const startOne = async (input: StartInput & { traceId: string; conversationId?: string }) => {
    const key = draftKeyOf(input);
    if (owner.current.key !== key) {
      owner.current = { key, generation: owner.current.generation + 1 };
      setRowsFor(key);
      setRows({ [input.traceId]: { status: "running" } });
    } else {
      set(input.traceId, { status: "running" });
    }
    const generation = owner.current.generation;
    const isCurrent = () => owner.current.generation === generation;
    try {
      const result = await call(input, selectionOf(input));
      const trace = result.traces.find((one) => one.traceId === input.traceId);
      if (isCurrent()) {
        set(
          input.traceId,
          trace ? { status: "done", trace, hasLateCosts: result.hasLateCosts } : { status: "gone" },
        );
      }
    } catch (error) {
      if (isCurrent()) set(input.traceId, { status: "failed", error });
    }
  };
  const clear = () => {
    owner.current = { key: undefined, generation: owner.current.generation + 1 };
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
  const call = (input: StartInput, selection?: TestSelection) =>
    test.mutateAsync(testInputOf({ projectId, input, ...(selection ? { selection } : {}) }));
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
