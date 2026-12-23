/**
 * Test it: the unsaved online evaluation run on recent traces its query matches, through
 * evaluations.testOnlineEvaluation: one listed trace, every listed trace side by side, or a
 * batch's whole window. Nothing is reported; each priced call is an EVALUATION_TEST cost row.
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

export type StartInput = Draft &
  Readonly<{
    savedCodeEvaluatorId: string | undefined;
    /** The saved version the editor shows, so the test runs the code on screen. */
    savedCodeVersion?: number | undefined;
  }>;

/** The listed traces a test runs on, and at conversation level the conversations they end. */
type TestSelection = Readonly<{ traceIds: readonly string[]; conversationIds?: readonly string[] }>;

/** The unsaved evaluation as a test or a backtest hands it to the evaluation module. */
export function testDraftOf(input: StartInput): OnlineEvaluationTestInput["draft"] {
  const { statement, write, savedCodeEvaluatorId, savedCodeVersion, level = "trace" } = input;
  const schedule = level === "batch" ? input.schedule : undefined;
  const isCode = write.type === "code";
  return {
    level,
    query: statement.trim(),
    evaluatorType: isCode ? `code/${savedCodeEvaluatorId ?? ""}` : write.evaluatorType,
    settings: write.settings,
    engine: write.engine,
    ...(isCode && savedCodeVersion !== undefined ? { evaluatorVersion: savedCodeVersion } : {}),
    ...(schedule ? { schedule } : {}),
    ...(input.mappings === undefined ? {} : { mappings: input.mappings }),
  };
}

function testInputOf({
  projectId,
  input,
  selection,
}: {
  projectId: string;
  input: StartInput;
  selection?: TestSelection;
}): OnlineEvaluationTestInput {
  return {
    projectId,
    limit: TEST_TRACE_LIMIT,
    ...(selection ? { traceIds: [...selection.traceIds] } : {}),
    ...(selection?.conversationIds?.length
      ? { conversationIds: [...selection.conversationIds] }
      : {}),
    draft: testDraftOf(input),
  };
}

/** A listed row: its trace, and the conversation it ends at conversation level. */
type ListedRowInput = Readonly<{ traceId: string; conversationId?: string }>;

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

  /** Marks the rows running under the draft's generation, starting a new one for a new draft. */
  const begin = (input: StartInput, traceIds: readonly string[]): number => {
    const key = draftKeyOf(input);
    const running = Object.fromEntries(
      traceIds.map((traceId) => [traceId, { status: "running" } as const]),
    );
    if (owner.current.key !== key) {
      owner.current = { key, generation: owner.current.generation + 1 };
      setRowsFor(key);
      setRows(running);
    } else {
      setRows((current) => ({ ...current, ...running }));
    }
    return owner.current.generation;
  };

  const runOne = async ({
    input,
    row,
    generation,
  }: {
    input: StartInput;
    row: ListedRowInput;
    generation: number;
  }) => {
    const isCurrent = () => owner.current.generation === generation;
    try {
      const result = await call(input, selectionOf(row));
      const trace = result.traces.find((one) => one.traceId === row.traceId);
      if (isCurrent()) {
        set(
          row.traceId,
          trace ? { status: "done", trace, hasLateCosts: result.hasLateCosts } : { status: "gone" },
        );
      }
    } catch (error) {
      if (isCurrent()) set(row.traceId, { status: "failed", error });
    }
  };

  const startOne = async (input: StartInput & ListedRowInput) => {
    const generation = begin(input, [input.traceId]);
    await runOne({ input, row: input, generation });
  };

  /** Every listed row at once, each answering on its own row as it comes back. */
  const startAll = async (input: StartInput, listed: readonly ListedRowInput[]) => {
    const generation = begin(
      input,
      listed.map((row) => row.traceId),
    );
    await Promise.all(listed.map((row) => runOne({ input, row, generation })));
  };
  const clear = () => {
    owner.current = { key: undefined, generation: owner.current.generation + 1 };
    setRowsFor(undefined);
    setRows({});
  };
  const rowsOf = (draft: Draft): Readonly<Record<string, RowRun>> =>
    rowsFor === draftKeyOf(draft) ? rows : {};
  return { startOne, startAll, clear, rowsOf };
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

  /** Every listed row at once: earlier results of the whole run are set aside, the list stays. */
  const startAll = async (input: StartInput, listed: readonly ListedRowInput[]) => {
    ++latest.current;
    setRanFor(undefined);
    setRun({ status: "idle" });
    await rows.startAll(input, listed);
  };

  return { runFor, rowsOf: rows.rowsOf, start, startOne: rows.startOne, startAll };
}
