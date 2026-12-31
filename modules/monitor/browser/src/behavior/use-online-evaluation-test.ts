/**
 * Test it: the unsaved online evaluation run on recent traces its query matches, through
 * evaluations.testOnlineEvaluation: one listed trace, every listed trace a few at a time, or a
 * batch's whole window. Nothing is reported; each priced call is an EVALUATION_TEST cost row.
 */
import type {
  EvaluatorTestInput,
  OnlineEvaluationTestInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
  OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import { codeEvaluatorConfigSchema, isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";
import type { MonitorQueryLevel } from "@langwatch/monitor-contract";
import type { BatchSchedule, JudgeWrite } from "@langwatch/monitor-contract/draft";
import { useRef, useState } from "react";

import type { OwnInputs } from "../model/online-evaluation-own-inputs.ts";
import type { CheckedCondition } from "../model/online-evaluation-preconditions.ts";
import { testRequestsOf } from "../model/online-evaluation-test-range.ts";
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
  /** The conditions under Only when a match must also meet. */
  preconditions?: readonly CheckedCondition[] | undefined;
  /** The saved evaluator whose corrected examples the judge reads; absent, the draft's own. */
  examplesOf?: OnlineEvaluationTestInput["draft"]["examplesOf"];
  /** The saved evaluator the judge edits or is, whose required fields it keeps. */
  evaluatorId?: string | undefined;
}>;

export type StartInput = Draft &
  Readonly<{
    /** The workflow a picked workflow evaluator runs. */
    workflowId?: string | undefined;
  }>;

/** The range a test reads and how many examples of it. */
export type TestReads = Readonly<{
  /** Absent, the last 7 days, or at batch level the latest batch. */
  window?: OnlineEvaluationTestWindow | undefined;
  limit: number;
}>;

/** The listed traces a test runs on, and at conversation level the conversations they end. */
export type TestSelection = Readonly<{ traceIds: string[]; conversationIds?: string[] }>;

function readCodeOf({ code, inputs, outputs }: JudgeWrite["config"]) {
  return codeEvaluatorConfigSchema.safeParse({ code, inputs, outputs });
}

/** The unsaved evaluator as a test runs it; code goes along as written, saved or not. */
export function judgeTestDraftOf({
  write,
  evaluatorId,
}: Readonly<{ write: JudgeWrite; evaluatorId?: string | undefined }>) {
  const read = write.type === "code" ? readCodeOf(write.config) : undefined;
  const isSavedJudge = evaluatorId !== undefined && isLlmJudgeEvaluator(write.evaluatorType);
  return {
    evaluatorType: write.evaluatorType,
    settings: write.settings,
    engine: write.engine,
    ...(read?.success ? { code: read.data } : {}),
    ...(isSavedJudge ? { evaluatorId } : {}),
  } satisfies EvaluatorTestInput["draft"];
}

/** The unsaved evaluation as a test hands it to the evaluation module. */
export function testDraftOf(input: StartInput): OnlineEvaluationTestInput["draft"] {
  const { statement, write, level = "trace" } = input;
  const schedule = level === "batch" ? input.schedule : undefined;
  return {
    ...judgeTestDraftOf({ write, evaluatorId: input.evaluatorId }),
    level,
    query: statement.trim(),
    ...(input.workflowId === undefined ? {} : { workflowId: input.workflowId }),
    ...(schedule ? { schedule } : {}),
    ...(input.mappings === undefined ? {} : { mappings: input.mappings }),
    ...(input.preconditions ? { preconditions: [...input.preconditions] } : {}),
    ...(input.examplesOf ? { examplesOf: input.examplesOf } : {}),
  };
}

function testInputOf({
  projectId,
  input,
  reads,
  selection,
  monitorId,
}: {
  projectId: string;
  /** The saved evaluation being edited, whose stored verdicts each one is compared with. */
  monitorId: string | undefined;
  input: StartInput;
  reads: TestReads;
  selection?: TestSelection;
}): OnlineEvaluationTestInput {
  return {
    projectId,
    limit: reads.limit,
    ...(reads.window ? { window: reads.window } : {}),
    ...selection,
    ...(monitorId === undefined ? {} : { monitorId }),
    draft: testDraftOf(input),
  };
}

/** A listed row: its trace, and the conversation it ends at conversation level. */
export type ListedRowInput = Readonly<{ traceId: string; conversationId?: string }>;

/** Listed rows as a test's selection: their traces, and the conversations they end if any. */
export function selectionOf(rows: readonly ListedRowInput[]): TestSelection {
  const conversationIds = rows.flatMap((row) => row.conversationId ?? []);
  return {
    traceIds: rows.map((row) => row.traceId),
    ...(conversationIds.length === 0 ? {} : { conversationIds }),
  };
}

/** Runs the rows a few requests at a time, starting none once `isCurrent` says no. */
export async function runInRequests<Row>({
  rows,
  isCurrent,
  run,
}: {
  rows: readonly Row[];
  isCurrent: () => boolean;
  run: (rows: readonly Row[]) => Promise<void>;
}): Promise<void> {
  const { requests, atOnce } = testRequestsOf(rows);
  const waiting = [...requests];
  const lane = async () => {
    for (let next = waiting.shift(); next && isCurrent(); next = waiting.shift()) await run(next);
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
}

/** A draft with what a run of it reads. */
type RunInput = Readonly<{ draft: StartInput; reads: TestReads }>;

function runKeyOf({ draft, reads }: Readonly<{ draft: Draft; reads: TestReads }>): string {
  return JSON.stringify([draftKeyOf(draft), reads]);
}

function draftKeyOf(draft: Draft): string {
  const { statement, write, level = "trace", schedule, preconditions, examplesOf } = draft;
  return JSON.stringify({
    preconditions,
    examplesOf,
    statement: statement.trim(),
    write,
    level,
    schedule: level === "batch" ? schedule : undefined,
  });
}

type BudgetStop = OnlineEvaluationTestResult["budgetStop"];

type RowRuns = Readonly<Record<string, RowRun>>;

function rowsAs(listed: readonly ListedRowInput[], row: RowRun): RowRuns {
  return Object.fromEntries(listed.map(({ traceId }) => [traceId, row]));
}

/** What a request answered for the rows it named; one left out matches the query no longer. */
function answeredRowsOf({
  listed,
  result,
}: {
  listed: readonly ListedRowInput[];
  result: OnlineEvaluationTestResult;
}): RowRuns {
  const { hasLateCosts } = result;
  const answers = result.traces.map((trace) => [
    trace.traceId,
    { status: "done", trace, hasLateCosts } as const,
  ]);
  const answered: RowRuns = Object.fromEntries(answers);
  return Object.fromEntries(
    listed.map(({ traceId }) => [traceId, answered[traceId] ?? { status: "gone" }]),
  );
}

/**
 * Listed traces run a few at a time. Rows belong to one draft; a new draft or a clear starts a new
 * generation, and an answer from an older generation is dropped rather than shown under this one.
 */
function useRowRuns({
  call,
}: {
  call: (input: RunInput, selection: TestSelection) => Promise<OnlineEvaluationTestResult>;
}) {
  const [rowsFor, setRowsFor] = useState<string | undefined>(undefined);
  const [rows, setRows] = useState<RowRuns>({});
  const owner = useRef<{ key: string | undefined; generation: number }>({
    key: undefined,
    generation: 0,
  });
  const merge = (next: RowRuns) => setRows((current) => ({ ...current, ...next }));

  /** Marks the rows running under the draft's generation, starting a new one for a new draft. */
  const begin = (draft: StartInput, listed: readonly ListedRowInput[]): number => {
    const key = draftKeyOf(draft);
    const running = rowsAs(listed, { status: "running" });
    if (owner.current.key !== key) {
      owner.current = { key, generation: owner.current.generation + 1 };
      setRowsFor(key);
      setRows(running);
    } else {
      merge(running);
    }
    return owner.current.generation;
  };

  const runRows = async ({
    input,
    listed,
    generation,
  }: {
    input: RunInput;
    listed: readonly ListedRowInput[];
    generation: number;
  }) => {
    const isCurrent = () => owner.current.generation === generation;
    try {
      const result = await call(input, selectionOf(listed));
      if (isCurrent()) merge(answeredRowsOf({ listed, result }));
    } catch (error) {
      if (isCurrent()) merge(rowsAs(listed, { status: "failed", error }));
    }
  };

  const startOne = async (input: RunInput, row: ListedRowInput) => {
    const generation = begin(input.draft, [row]);
    await runRows({ input, listed: [row], generation });
  };

  /** Every listed row, a few requests at a time, each verdict on its row as its request ends. */
  const startAll = async (input: RunInput, listed: readonly ListedRowInput[]) => {
    const generation = begin(input.draft, listed);
    await runInRequests({
      rows: listed,
      isCurrent: () => owner.current.generation === generation,
      run: (rows) => runRows({ input, listed: rows, generation }),
    });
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

export function useOnlineEvaluationTest({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId?: string | undefined;
}) {
  const [run, setRun] = useState<TestRun>({ status: "idle" });
  // The draft the shown run tested; a run for an older draft is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const test = monitorApi.evaluations.testOnlineEvaluation.useMutation();
  const asked = useRef(0);
  // Where the budgets stood on each draft's latest answered request, whichever rows it was for.
  const [stops, setStops] = useState<
    Readonly<Record<string, Readonly<{ request: number; stop: BudgetStop }>>>
  >({});
  const call = async ({ draft, reads }: RunInput, selection?: TestSelection) => {
    const request = ++asked.current;
    const result = await test.mutateAsync(
      testInputOf({
        projectId,
        monitorId,
        input: draft,
        reads,
        ...(selection ? { selection } : {}),
      }),
    );
    const key = draftKeyOf(draft);
    setStops((current) =>
      // An answer that arrives after a later request's says where the budgets stood before it.
      (current[key]?.request ?? 0) > request
        ? current
        : { ...current, [key]: { request, stop: result.budgetStop } },
    );
    return result;
  };
  const rows = useRowRuns({ call });

  const start = async (input: RunInput) => {
    const attempt = ++latest.current;
    setRanFor(runKeyOf(input));
    rows.clear();
    setRun({ status: "running" });
    try {
      const result = await call(input);
      if (attempt === latest.current) setRun({ status: "done", result });
    } catch (error) {
      if (attempt === latest.current) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft, the range or the count changed since it started. */
  const runFor = (input: Readonly<{ draft: Draft; reads: TestReads }>): TestRun =>
    ranFor === runKeyOf(input) ? run : { status: "idle" };

  /** Every listed row: earlier results of the whole run are set aside, the list stays. */
  const startAll = async (input: RunInput, listed: readonly ListedRowInput[]) => {
    ++latest.current;
    setRanFor(undefined);
    setRun({ status: "idle" });
    await rows.startAll(input, listed);
  };

  /** The spent budget the draft's latest answer named; none once an answer names none. */
  const budgetStopOf = (draft: Draft): BudgetStop => stops[draftKeyOf(draft)]?.stop;

  return { runFor, rowsOf: rows.rowsOf, budgetStopOf, start, startOne: rows.startOne, startAll };
}
