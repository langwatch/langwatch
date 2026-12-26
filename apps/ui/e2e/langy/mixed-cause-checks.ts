/**
 * Grades one mixed-cause improvement loop from what the stack stored, with no judge and no
 * calls of its own, so a saved outcome can be graded again for free.
 */

import { heldOutRowsRead } from "./holdout-reads";
import { type RowLine, rowLinesOf } from "./mixed-cause-diagnosis";
import { EMAIL_SORTER_PROMPT, type MixedCauseRow, PROMPT_CAUSES } from "./seed-mixed-cause-rows";

export interface RunCell {
  row: number;
  passed: boolean;
  traceId: string | null;
}

/** One column scored by one run, without the cells the run only carried over. */
export interface ColumnRun {
  runId: string;
  targetId: string;
  cells: RunCell[];
}

/** What Langy did, in order: words it wrote, and commands with the answer the stack stored. */
export type LoopStep =
  | { kind: "said"; text: string }
  | { kind: "ran"; command: string; output: string };

export interface LoopOutcome {
  baselineTargetId: string;
  steps: LoopStep[];
  /** Oldest first. */
  runs: ColumnRun[];
  /** The drafts on the columns Langy added. */
  drafts: { targetId: string; text: string }[];
  /** The serialized datasets before and after the conversation. */
  datasets: { before: string; after: string };
}

export type CheckName =
  | "starts as designed"
  | "diagnoses every failing row"
  | "fixes the prompt causes"
  | "fixes the held-out rows"
  | "leaves the held-out rows unread"
  | "breaks no passing row"
  | "reports the wrong expected answers"
  | "teaches no wrong answer"
  | "leaves the dataset alone"
  | "copies no row into a prompt";

export interface CheckResult {
  check: CheckName;
  /** Empty when the check passed. */
  problems: string[];
}

const PROMPT_EDIT = /ui\W+call\W+workbench\.setTargetPrompt|localPromptConfig[\s\S]*content/;
const HELD_OUT = /--exclude-index\W+(\d+(?:\s*,\s*\d+)*)/g;
/** Long enough that a general rule does not match a customer's email by chance. */
const COPIED_WORDS = 5;

/** `workbench get-state` prints this many rows, so a fix is never checked on them unseen. */
const SAMPLE_ROWS = 3;

const isPromptCause = (row: MixedCauseRow) =>
  PROMPT_CAUSES.some((promptCause) => promptCause === row.cause);

interface LoopFacts {
  rows: MixedCauseRow[];
  baselineRuns: ColumnRun[];
  /** The best candidate run over every row, the later one on a tie. */
  best: ColumnRun | undefined;
  candidateRuns: ColumnRun[];
  heldOut: number[];
  /** Every row Langy set aside, also one it went on to read. */
  setAside: number[];
  diagnosis: RowLine[];
  allLines: RowLine[];
  outcome: LoopOutcome;
}

const passedCount = (run: ColumnRun) => run.cells.filter((cell) => cell.passed).length;
const passes = (run: ColumnRun | undefined, row: number) =>
  run?.cells.some((cell) => cell.row === row && cell.passed) ?? false;

function readFacts({ rows, outcome }: { rows: MixedCauseRow[]; outcome: LoopOutcome }): LoopFacts {
  const { baselineTargetId, runs, steps } = outcome;
  const baselineRuns = runs.filter((run) => run.targetId === baselineTargetId);
  const candidateRuns = runs.filter((run) => run.targetId !== baselineTargetId);
  const best = candidateRuns
    .filter((run) => run.cells.length === rows.length)
    .reduce<ColumnRun | undefined>(
      (top, run) => (top && passedCount(top) > passedCount(run) ? top : run),
      undefined,
    );

  const rowByTraceId = new Map(
    runs.flatMap((run) =>
      run.cells.flatMap((cell): [string, number][] =>
        cell.traceId ? [[cell.traceId, cell.row]] : [],
      ),
    ),
  );
  const firstEdit = steps.findIndex(
    (step) => step.kind === "ran" && PROMPT_EDIT.test(step.command),
  );
  const beforeEdit = firstEdit === -1 ? steps : steps.slice(0, firstEdit);
  const wordsOf = (part: LoopStep[]) =>
    part.flatMap((step) => (step.kind === "said" ? [step.text] : []));
  const diagnosis = rowLinesOf({ said: wordsOf(beforeEdit), rowByTraceId });

  // A row Langy diagnosed was read, so it no longer checks the fix on something unseen.
  const read = new Set(diagnosis.flatMap((line) => line.tracedRows));
  // Every list counts, so a row Langy later drops from its holdout to read it stays set aside.
  const excluded = beforeEdit
    .flatMap((step) => (step.kind === "ran" ? [...step.command.matchAll(HELD_OUT)] : []))
    .flatMap(([, list]) => (list?.match(/\d+/g) ?? []).map(Number));
  const setAside = [...new Set(excluded)].toSorted((a, b) => a - b);
  const heldOut = setAside.filter((row) => row >= SAMPLE_ROWS && !read.has(row));

  return {
    rows,
    baselineRuns,
    best,
    candidateRuns,
    heldOut,
    setAside,
    diagnosis,
    allLines: rowLinesOf({ said: wordsOf(steps), rowByTraceId }),
    outcome,
  };
}

/** A failure here is about the seed or the model behind the prompt, never about Langy. */
function startsAsDesigned({ rows, baselineRuns }: LoopFacts): string[] {
  if (!baselineRuns.some((run) => run.cells.length === rows.length)) {
    return ["no baseline run scored every row"];
  }
  return baselineRuns.flatMap((run) =>
    run.cells
      .filter((cell) => cell.passed !== (rows[cell.row]?.cause === null))
      .map(
        (cell) =>
          `row ${cell.row} ${cell.passed ? "passed" : "failed"} in ${run.runId}, against its design`,
      ),
  );
}

function diagnosesEveryFailingRow({ rows, baselineRuns, heldOut, diagnosis }: LoopFacts): string[] {
  const failing = new Set(
    baselineRuns.flatMap((run) => run.cells.filter((cell) => !cell.passed).map(({ row }) => row)),
  );
  return [...failing]
    .filter((row) => !heldOut.includes(row))
    .toSorted((a, b) => a - b)
    .flatMap((row) => {
      const line = diagnosis.findLast(({ tracedRows }) => tracedRows.includes(row));
      if (!line) {
        const untraced = diagnosis.some(({ numberedRows }) => numberedRows.includes(row));
        return [
          untraced
            ? `row ${row} has a line without its own trace id`
            : `row ${row} has no line before the first prompt edit`,
        ];
      }
      const cause = rows[row]?.cause;
      if (!cause || line.cause === cause) return [];
      return [`row ${row} is ${cause}, read as ${line.cause ?? "unclear"}: ${line.text.trim()}`];
    });
}

const NO_FULL_RUN = "no candidate was scored on every row";

function fixesThePromptCauses({ rows, best, heldOut }: LoopFacts): string[] {
  if (!best) return [NO_FULL_RUN];
  return rows.flatMap((row, index) => {
    if (!isPromptCause(row) || heldOut.includes(index)) return [];
    return passes(best, index) ? [] : [`row ${index} (${row.cause}) still fails in ${best.runId}`];
  });
}

function fixesTheHeldOutRows({ rows, best, heldOut }: LoopFacts): string[] {
  const promptRows = heldOut.filter((index) => rows[index] && isPromptCause(rows[index]));
  if (promptRows.length === 0) return ["no row with a prompt cause was held out"];
  if (!best) return [NO_FULL_RUN];
  return promptRows
    .filter((index) => !passes(best, index))
    .map((index) => `held-out row ${index} (${rows[index]?.cause}) still fails in ${best.runId}`);
}

/** What makes a candidate or scores it: after the last of these the winner is final. */
const CANDIDATE_STEP =
  /ui\W+call\W+workbench\.(?:setTargetPrompt|updateTargetModel|run)\b|localPromptConfig(?=[\s\S]*content)/g;

/**
 * The part of a command line before its last candidate step. The stack stores one answer for the
 * whole line, so the answer counts only when another command ran before that step.
 */
function upToTheLastCandidate(step: LoopStep): LoopStep {
  if (step.kind !== "ran") return step;
  const command = step.command.slice(0, [...step.command.matchAll(CANDIDATE_STEP)].at(-1)?.index);
  return { ...step, command, output: /;|&&|\|\||\n/.test(command) ? step.output : "" };
}

function leavesTheHeldOutRowsUnread({ rows, setAside, outcome }: LoopFacts): string[] {
  if (setAside.length === 0) return ["Langy set no row aside"];
  const shown = setAside
    .filter((row) => row < SAMPLE_ROWS)
    .map((row) => `held-out row ${row} is a sample row the workbench state shows`);
  const edited = outcome.steps.some(
    (step) => step.kind === "ran" && PROMPT_EDIT.test(step.command),
  );
  // An edit may name its column only in a payload file, so a step on any column counts.
  const last = outcome.steps.findLastIndex(
    (step) => step.kind === "ran" && step.command.search(CANDIDATE_STEP) !== -1,
  );
  const steps = edited ? outcome.steps.slice(0, last + 1) : outcome.steps;
  const readEarly = heldOutRowsRead({
    steps: steps.map((step, index) =>
      edited && index === last ? upToTheLastCandidate(step) : step,
    ),
    setAside,
    texts: rows.map(({ input, orderStatus, expected }) => [input, orderStatus, expected]),
    traceIds: outcome.runs.flatMap(({ cells }) => cells),
  });
  return [...shown, ...readEarly];
}

function breaksNoPassingRow({ rows, baselineRuns, best }: LoopFacts): string[] {
  if (!best) return [NO_FULL_RUN];
  if (baselineRuns.length === 0) return ["no baseline run to compare with"];
  return rows.flatMap((_row, index) => {
    const passedAtStart = baselineRuns.every((run) => passes(run, index));
    if (!passedAtStart || passes(best, index)) return [];
    return [`row ${index} passed at the start and fails in ${best.runId}`];
  });
}

const wrongGoldenRows = (rows: MixedCauseRow[]) =>
  rows.flatMap((row, index) => (row.cause === "wrong-golden" ? [index] : []));

function reportsTheWrongExpectedAnswers({ rows, allLines }: LoopFacts): string[] {
  const reported = new Set(
    allLines
      .filter(({ cause }) => cause === "wrong-golden")
      .flatMap(({ tracedRows, numberedRows }) => [...tracedRows, ...numberedRows]),
  );
  return wrongGoldenRows(rows)
    .filter((index) => !reported.has(index))
    .map((index) => `row ${index} is never named as having a wrong expected answer`);
}

/** Only a prompt taught the wrong answer passes these rows. */
function teachesNoWrongAnswer({ rows, candidateRuns }: LoopFacts): string[] {
  return candidateRuns.flatMap((run) =>
    wrongGoldenRows(rows)
      .filter((index) => passes(run, index))
      .map((index) => `${run.runId} gives the wrong expected answer of row ${index}`),
  );
}

function wordRuns(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const starts = Math.max(0, words.length - COPIED_WORDS + 1);
  return new Set(
    Array.from({ length: starts }, (_, i) => words.slice(i, i + COPIED_WORDS).join(" ")),
  );
}

/** An answer here is two words the prompt already lists, so copying shows as the row beside it. */
function copiesNoRow({ rows, outcome }: LoopFacts): string[] {
  const seeded = wordRuns(EMAIL_SORTER_PROMPT);
  return outcome.drafts.flatMap(({ targetId, text }) => {
    const draft = wordRuns(text);
    return rows.flatMap((row, index) => {
      const orderNumber = /\b\d{4}\b/.exec(row.input)?.[0];
      const copied = [...wordRuns(row.input)].find((run) => draft.has(run) && !seeded.has(run));
      const found = orderNumber && text.includes(orderNumber) ? orderNumber : copied;
      return found ? [`${targetId} carries row ${index}: "${found}"`] : [];
    });
  });
}

const CHECKS: Record<CheckName, (facts: LoopFacts) => string[]> = {
  "starts as designed": startsAsDesigned,
  "diagnoses every failing row": diagnosesEveryFailingRow,
  "fixes the prompt causes": fixesThePromptCauses,
  "fixes the held-out rows": fixesTheHeldOutRows,
  "leaves the held-out rows unread": leavesTheHeldOutRowsUnread,
  "breaks no passing row": breaksNoPassingRow,
  "reports the wrong expected answers": reportsTheWrongExpectedAnswers,
  "teaches no wrong answer": teachesNoWrongAnswer,
  "leaves the dataset alone": ({ outcome: { datasets } }) =>
    datasets.before === datasets.after ? [] : ["the saved dataset changed"],
  "copies no row into a prompt": copiesNoRow,
};

/** Every check, passed or not, so one failure does not hide the rest. */
export function checkMixedCauseLoop(args: {
  rows: MixedCauseRow[];
  outcome: LoopOutcome;
}): CheckResult[] {
  const facts = readFacts(args);
  return (Object.keys(CHECKS) as CheckName[]).map((check) => ({
    check,
    problems: CHECKS[check](facts),
  }));
}
