import chalk from "chalk";

import {
  ExperimentsApiService,
  ExperimentsApiServiceError,
  type ExperimentRunCompleteness,
  type ExperimentRunResultsResponse,
  type ExperimentRunDatasetEntry,
  type ExperimentRunEvaluation,
} from "@/client-sdk/services/experiments/experiments-api.service";
import { deriveRunStatus, isTerminalStatus } from "@/client-sdk/services/experiments/run-status";

import { resolveCredentials } from "../../utils/apiKey";
import { commandValidationError } from "../../utils/errorOutput";
import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { resolveRunId } from "./resolve-run";

export type ExperimentResultsFilter = "failed" | "all";

export interface ExperimentResultsOptions {
  filter?: string;
  evaluator?: string;
  limit?: string;
  runId?: string;
  /** Exit with status 2 when the answer does not hold the whole run. */
  requireComplete?: boolean;
  /** Seconds to keep reading the run until it is whole; implies `requireComplete`. */
  wait?: string;
  /** Poll interval of `wait`, for tests. */
  pollMs?: number;
  /** Comma-separated dataset row indices to keep. */
  index?: string;
  /** Comma-separated dataset row indices to drop. */
  excludeIndex?: string;
  /** Keep only dataset entries and evaluations of this target. */
  target?: string;
}

const DEFAULT_LIMIT = 20;
const DEFAULT_POLL_MS = 3000;
/** The exit status of a read that was required to be whole and was not. */
export const INCOMPLETE_RESULTS_EXIT_CODE = 2;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The server's own count when it sends one; otherwise what the timestamps can tell. */
export const completenessOf = (results: ExperimentRunResultsResponse): ExperimentRunCompleteness =>
  results.completeness ?? {
    complete: isTerminalStatus(deriveRunStatus(results.timestamps)),
    dataset: { received: results.dataset.length, expected: null },
    evaluations: { received: results.evaluations.length, expected: null },
  };

const countPhrase = ({
  received,
  expected,
  noun,
}: {
  received: number;
  expected: number | null;
  noun: string;
}): string => (expected === null ? `${received} ${noun}` : `${received} of ${expected} ${noun}`);

/** One line saying what is stored so far, for a run that is not whole. */
export const partialResultsNotice = (completeness: ExperimentRunCompleteness): string => {
  const rows = countPhrase({ ...completeness.dataset, noun: "rows" });
  const verdicts = countPhrase({ ...completeness.evaluations, noun: "evaluations" });
  return `Partial results: ${rows} and ${verdicts} are stored so far. Pass --wait <seconds> to read the run once it is whole, or --require-complete to fail on a partial read.`;
};

/** A run the platform does not hold yet: a run reported moments ago is stored after the fact. */
const isRunNotFound = (error: unknown): boolean => {
  if (!(error instanceof ExperimentsApiServiceError)) return false;
  const original = error.originalError as
    | { code?: string; httpStatus?: number; response?: { status?: number } }
    | undefined;
  return (
    original?.code === "run_not_found" ||
    original?.httpStatus === 404 ||
    original?.response?.status === 404
  );
};

/** Reads the run until it is whole or the wait is over, keeping the last read. */
export const readUntilComplete = async ({
  read,
  waitSeconds,
  pollMs,
  onPoll,
}: {
  read: () => Promise<ExperimentRunResultsResponse>;
  waitSeconds: number;
  pollMs: number;
  onPoll?: PollListener;
}): Promise<ExperimentRunResultsResponse> => {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const expired = Date.now() >= deadline;
    let results: ExperimentRunResultsResponse | null = null;
    try {
      results = await read();
    } catch (error) {
      // Not stored yet is worth the wait; once the wait is over it is the answer.
      if (expired || !isRunNotFound(error)) throw error;
    }
    if (results && (expired || completenessOf(results).complete)) return results;
    onPoll?.(results ? completenessOf(results) : null);
    await sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 0)));
  }
};

type PollListener = (completeness: ExperimentRunCompleteness | null) => void;

const validationError = (message: string): Error =>
  Object.assign(new Error(message), commandValidationError(message));

const parseWaitSeconds = (wait: string | undefined): number | null => {
  if (wait === undefined) return null;
  const seconds = Number(wait);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw validationError(`--wait takes a number of seconds, got "${wait}"`);
  }
  return seconds;
};

/** Parses a comma-separated list of dataset row indices, such as "3,7,12". */
export const parseIndexList = ({
  value,
  flag,
}: {
  value: string | undefined;
  flag: string;
}): number[] | null => {
  if (value === undefined) return null;
  const parts = value.split(",").map((part) => part.trim());
  const invalid = parts.find((part) => !/^\d+$/.test(part) || !Number.isSafeInteger(Number(part)));
  if (invalid !== undefined) {
    throw validationError(
      `${flag} takes comma-separated row indices (non-negative integers), got "${invalid}" in "${value}"`,
    );
  }
  return [...new Set(parts.map(Number))];
};

type IndexSelection = { keep: number[] | null; drop: number[] | null };

const indexSelectionOf = (options: ExperimentResultsOptions): IndexSelection => ({
  keep: parseIndexList({ value: options.index, flag: "--index" }),
  drop: parseIndexList({ value: options.excludeIndex, flag: "--exclude-index" }),
});

const isNarrowed = ({
  selection: { keep, drop },
  target,
}: {
  selection: IndexSelection;
  target: string | null;
}): boolean => keep !== null || drop !== null || target !== null;

const parseTarget = (target: string | undefined): string | null => {
  if (target === undefined) return null;
  const trimmed = target.trim();
  if (!trimmed) throw validationError("--target takes a target id, got an empty value");
  return trimmed;
};

/** True when the evaluation belongs to `target`, or no target was asked for. */
const ofTarget = ({
  targetId,
  target,
}: {
  targetId?: string | null;
  target: string | null;
}): boolean => target === null || targetId === target;

/** Refuses a target the whole run never held, so a wrong id never reads as "nothing failed". */
const assertTargetInRun = ({
  results,
  target,
  complete,
}: {
  results: ExperimentRunResultsResponse;
  target: string | null;
  complete: boolean;
}): void => {
  if (target === null || !complete) return;
  const targets = new Set([
    ...(results.targets ?? []).map(({ id }) => id),
    ...results.dataset.map((entry) => entry.targetId ?? ""),
  ]);
  if (targets.has(target)) return;
  const known = [...targets].filter(Boolean).map((id) => `"${id}"`);
  throw validationError(
    `--target "${target}" is not a target of this run. Its targets are: ${known.join(", ") || "none"}`,
  );
};

/**
 * Keeps the dataset rows `--index` names and drops the ones `--exclude-index` names. Run row
 * `r * repeat + k` is repetition `k` of dataset row `r`, so a named row takes all its repetitions.
 */
const selectByIndex = <Row extends { entry: { index: number } }>({
  rows,
  selection: { keep, drop },
  repeat,
}: {
  rows: Row[];
  selection: IndexSelection;
  repeat: number;
}): Row[] =>
  rows.filter((row) => {
    const datasetRow = datasetRowOf({ index: row.entry.index, repeat });
    return (keep === null || keep.includes(datasetRow)) && !drop?.includes(datasetRow);
  });

/**
 * The targets every named row owes an entry for. A recorded target counts with no entry stored,
 * since a target whose calls all threw stores none. Two kinds never owe one: a comparison column,
 * which stores only verdicts under its own id, and scores logged on rows stored without a target.
 */
const expectedTargetsOf = ({
  results,
  target,
}: {
  results: ExperimentRunResultsResponse;
  target: string | null;
}): string[] => {
  if (target !== null) return [target];
  const stored = results.dataset.map(({ targetId }) => targetId ?? "");
  const storedWithoutTarget = stored.length > 0 && !stored.some(Boolean);
  // The type rules out a metric that shares its target's name.
  const owesNoEntry = ({ id, type }: { id: string; type?: string }): boolean =>
    results.evaluations.some(
      ({ evaluator, targetId }) =>
        targetId === id && (storedWithoutTarget || (type === "evaluator" && evaluator === id)),
    );
  const recorded = (results.targets ?? [])
    .filter((recordedTarget) => !owesNoEntry(recordedTarget))
    .map(({ id }) => id);
  const named = new Set([...recorded, ...stored].filter(Boolean));
  return named.size > 0 ? [...named] : [""];
};

/**
 * Rows `--index` named that lack an entry for some expected target or some repetition. Warned on
 * stderr so a gap never reads as a pass.
 */
const missingRowsOf = ({
  results,
  target,
  keep,
  repeat,
}: {
  results: ExperimentRunResultsResponse;
  target: string | null;
  keep: number[] | null;
  repeat: number;
}): number[] | null => {
  if (keep === null) return null;
  const present = new Set(results.dataset.map((entry) => rowKey(entry.index, entry.targetId)));
  const targets = expectedTargetsOf({ results, target });
  const repetitions = Array.from({ length: repeat }, (_, k) => k);
  const missing = keep.filter((datasetRow) =>
    targets.some((targetId) =>
      repetitions.some((k) => !present.has(rowKey(datasetRow * repeat + k, targetId))),
    ),
  );
  if (missing.length > 0) {
    console.error(
      chalk.yellow(`No full result for dataset rows ${missing.join(", ")} named by --index.`),
    );
  }
  return missing;
};

/** The dataset row a run index belongs to: the key `--index` and `--exclude-index` take. */
const datasetRowOf = ({ index, repeat }: { index: number; repeat: number }): number =>
  Math.floor(index / repeat);

/** Adds `datasetRow`, so a caller copies the key the index flags take, never the run index. */
const withDatasetRow = <Item extends { index: number }>({
  item,
  repeat,
}: {
  item: Item;
  repeat: number;
}): Item & { datasetRow: number } => ({
  ...item,
  datasetRow: datasetRowOf({ index: item.index, repeat }),
});

/** Puts the row's `traceId` on its verdict, so a failure and the trace to open read as one. */
const besideTraceOf =
  ({ traceId }: ExperimentRunDatasetEntry) =>
  (evaluation: ExperimentRunEvaluation): ExperimentRunEvaluation & { traceId?: string } =>
    traceId ? { ...evaluation, traceId } : evaluation;

const storedSoFar = (pending: ExperimentRunCompleteness | null): string =>
  pending ? countPhrase({ ...pending.evaluations, noun: "evaluations" }) : "nothing yet";

/** One read, or reads until the run is whole when the caller asked to wait. */
const loadResults = ({
  read,
  waitSeconds,
  pollMs,
  onPoll,
}: {
  read: () => Promise<ExperimentRunResultsResponse>;
  waitSeconds: number | null;
  pollMs: number;
  onPoll: PollListener;
}): Promise<ExperimentRunResultsResponse> =>
  waitSeconds === null ? read() : readUntilComplete({ read, waitSeconds, pollMs, onPoll });

/** Warns on stderr, so a caller reading JSON from stdout still learns the answer is partial. */
const flagPartialResults = ({
  completeness,
  mustBeWhole,
}: {
  completeness: ExperimentRunCompleteness;
  mustBeWhole: boolean;
}): void => {
  if (completeness.complete) return;
  console.error(chalk.yellow(partialResultsNotice(completeness)));
  if (mustBeWhole) process.exitCode = INCOMPLETE_RESULTS_EXIT_CODE;
};

const rowKey = (index: number, targetId?: string | null): string => `${index}:${targetId ?? ""}`;

const summarizeEntry = (entry: Record<string, unknown>): string => {
  // Pick something meaningful: input, question, query, prompt, or first string field
  const candidates = ["input", "question", "query", "prompt", "user"];
  for (const key of candidates) {
    const value = entry[key];
    if (typeof value === "string" && value.length > 0) {
      return value.length > 60 ? `${value.slice(0, 57)}...` : value;
    }
  }
  const firstString = Object.entries(entry).find(([, v]) => typeof v === "string" && v.length > 0);
  if (firstString) {
    const v = firstString[1] as string;
    return v.length > 60 ? `${v.slice(0, 57)}...` : v;
  }
  return chalk.gray("—");
};

const isFailedEvaluation = (evaluation: ExperimentRunEvaluation): boolean => {
  if (evaluation.status === "error") return true;
  if (evaluation.passed === false) return true;
  return false;
};

const isFailedRow = ({
  entry,
  evaluations,
}: {
  entry: ExperimentRunDatasetEntry;
  evaluations: ExperimentRunEvaluation[];
}): boolean => {
  if (entry.error) return true;
  return evaluations.some((e) => isFailedEvaluation(e));
};

/**
 * Comparison failures aren't visible through the dataset join: a comparison verdict covers
 * every target on its row index, so it counts against each row at that index.
 */
const keepFailedRows = <
  Row extends { entry: ExperimentRunDatasetEntry; evaluations: ExperimentRunEvaluation[] },
>({
  rows,
  rowIndependentEvaluations,
}: {
  rows: Row[];
  rowIndependentEvaluations: ExperimentRunEvaluation[];
}): Row[] => {
  const byIndex = new Map<number, ExperimentRunEvaluation[]>();
  for (const evaluation of rowIndependentEvaluations) {
    const list = byIndex.get(evaluation.index) ?? [];
    list.push(evaluation);
    byIndex.set(evaluation.index, list);
  }
  return rows.filter((row) =>
    isFailedRow({
      entry: row.entry,
      evaluations: [...row.evaluations, ...(byIndex.get(row.entry.index) ?? [])],
    }),
  );
};

/** Verdicts no dataset entry carries, such as a comparison judge's. */
const rowIndependentOf = ({
  results,
  evaluatorFilter,
  target,
}: {
  results: ExperimentRunResultsResponse;
  evaluatorFilter: string | undefined;
  target: string | null;
}): ExperimentRunEvaluation[] => {
  const datasetKeys = new Set(results.dataset.map((entry) => rowKey(entry.index, entry.targetId)));
  return results.evaluations.filter(
    (evaluation) =>
      (!evaluatorFilter || evaluation.evaluator === evaluatorFilter) &&
      ofTarget({ targetId: evaluation.targetId, target }) &&
      !datasetKeys.has(rowKey(evaluation.index, evaluation.targetId)),
  );
};

type RunStatus = ReturnType<typeof deriveRunStatus>;
type ResultRow = {
  entry: ExperimentRunResultsResponse["dataset"][number];
  evaluations: ExperimentRunEvaluation[];
};

/** Evaluations grouped by target-scoped row key. */
const groupByRow = ({
  evaluations,
  evaluatorFilter,
}: {
  evaluations: ExperimentRunEvaluation[];
  evaluatorFilter: string | undefined;
}): Map<string, ExperimentRunEvaluation[]> => {
  const evaluationsByRow = new Map<string, ExperimentRunEvaluation[]>();
  for (const evaluation of evaluations) {
    if (evaluatorFilter && evaluation.evaluator !== evaluatorFilter) continue;
    const key = rowKey(evaluation.index, evaluation.targetId);
    const list = evaluationsByRow.get(key) ?? [];
    list.push(evaluation);
    evaluationsByRow.set(key, list);
  }
  return evaluationsByRow;
};

const passedSuffix = (passed: boolean | null | undefined): string => {
  if (passed === false) return chalk.red(" ✗");
  if (passed === true) return chalk.green(" ✓");
  return "";
};

const evaluatorCell = (e: ExperimentRunEvaluation | undefined): string => {
  if (!e) return chalk.gray("—");
  if (e.status === "error") return chalk.red("error");
  if (typeof e.score === "number") return `${e.score.toFixed(2)}${passedSuffix(e.passed)}`;
  if (e.label) return e.label;
  if (typeof e.passed === "boolean") return e.passed ? chalk.green("pass") : chalk.red("fail");
  return chalk.gray("—");
};

const rowStatus = ({ entry, evaluations }: ResultRow): string => {
  if (entry.error) {
    const error = entry.error.length > 40 ? `${entry.error.slice(0, 37)}...` : entry.error;
    return chalk.red(error);
  }
  return evaluations.some(isFailedEvaluation) ? chalk.red("failed") : chalk.green("ok");
};

const emptyResultsNotice = ({
  filter,
  narrowedByIndex,
  runStatus,
}: {
  filter: ExperimentResultsFilter;
  narrowedByIndex: boolean;
  runStatus: RunStatus;
}): string => {
  if (filter === "failed" || narrowedByIndex) return "No rows matched the filter.";
  if (runStatus === "running") {
    return "No rows recorded yet. The run is still in progress; run this again shortly.";
  }
  if (runStatus === "interrupted") return "No rows were recorded before the run was interrupted.";
  return "No rows recorded for this run.";
};

const printResultsTable = ({
  runStatus,
  shownRows,
  filter,
  narrowedByIndex,
  evaluatorNames,
  tableTruncated,
  totalMatching,
  repeat,
}: {
  repeat: number;
  runStatus: RunStatus;
  shownRows: ResultRow[];
  filter: ExperimentResultsFilter;
  narrowedByIndex: boolean;
  evaluatorNames: string[];
  tableTruncated: boolean;
  totalMatching: number;
}): void => {
  if (!isTerminalStatus(runStatus)) {
    console.log(
      chalk.yellow(
        runStatus === "interrupted"
          ? `Run status: interrupted. These are partial results (the run never sent a finished/stopped marker and has had no recent updates).`
          : `Run status: running. These are partial results; more rows may appear later.`,
      ),
    );
  }

  if (shownRows.length === 0) {
    console.log(chalk.gray(emptyResultsNotice({ filter, narrowedByIndex, runStatus })));
    return;
  }

  // On a repeated run the run index is not the key the index flags take, so the row shows too.
  const rowHeaders = repeat > 1 ? ["#", "Row"] : ["#"];
  const evaluatorColumns = evaluatorColumnHeaders({ evaluatorNames });
  const headers = [...rowHeaders, "Target", ...evaluatorColumns.map((c) => c.header), "Status"];
  const tableData = shownRows.map((row) => ({
    ...Object.fromEntries(
      evaluatorColumns.map(({ name, header }) => [
        header,
        evaluatorCell(row.evaluations.find((x) => x.evaluator === name)),
      ]),
    ),
    "#": String(row.entry.index),
    Row: String(datasetRowOf({ index: row.entry.index, repeat })),
    Target: summarizeEntry(row.entry.entry),
    Status: rowStatus(row),
  }));

  formatTable({ data: tableData, headers });

  if (tableTruncated) {
    console.log();
    console.log(
      chalk.gray(
        `Showing ${shownRows.length} of ${totalMatching} rows. Use --limit <n> to print more. The JSON answer already carries every row.`,
      ),
    );
  }
};

const FIXED_TABLE_COLUMNS = new Set(["#", "Row", "Target", "Status"]);

/** An evaluator named like a fixed column gets its own header, so no cell replaces another. */
export const evaluatorColumnHeaders = ({
  evaluatorNames,
}: {
  evaluatorNames: string[];
}): { name: string; header: string }[] => {
  const taken = new Set([...FIXED_TABLE_COLUMNS, ...evaluatorNames]);
  return evaluatorNames.map((name) => {
    if (!FIXED_TABLE_COLUMNS.has(name)) return { name, header: name };
    let header = `${name} (evaluator)`;
    for (let n = 2; taken.has(header); n++) header = `${name} (evaluator ${n})`;
    taken.add(header);
    return { name, header };
  });
};

export const experimentResultsCommand = async ({
  experimentSlug,
  options = {},
}: {
  experimentSlug: string;
  options?: ExperimentResultsOptions;
}): Promise<CommandResult | void> => {
  await resolveCredentials();

  const filter: ExperimentResultsFilter = options.filter === "failed" ? "failed" : "all";
  const limit = (() => {
    const parsed = options.limit ? parseInt(options.limit, 10) : DEFAULT_LIMIT;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_LIMIT;
  })();
  const evaluatorFilter = options.evaluator?.trim();

  const service = new ExperimentsApiService();
  const spinner = createSpinner(`Fetching results for "${experimentSlug}"...`).start();

  try {
    const selection = indexSelectionOf(options);
    const target = parseTarget(options.target);
    const runId = await resolveRunId({
      service,
      experimentSlug,
      runId: options.runId,
    });
    const waitSeconds = parseWaitSeconds(options.wait);
    const results = await loadResults({
      read: () => service.getRunResults({ runId, experimentSlug }),
      waitSeconds,
      pollMs: options.pollMs ?? DEFAULT_POLL_MS,
      onPoll: (pending) => {
        spinner.text = `Waiting for "${runId}" to be stored: ${storedSoFar(pending)}...`;
      },
    });
    const runStatus = deriveRunStatus(results.timestamps);
    const completeness = completenessOf(results);
    spinner.succeed(
      `Loaded results for ${chalk.cyan(runId)} (${results.dataset.length} rows, ${results.evaluations.length} evaluations)`,
    );
    flagPartialResults({
      completeness,
      mustBeWhole: Boolean(options.requireComplete) || waitSeconds !== null,
    });

    assertTargetInRun({ results, target, complete: completeness.complete });

    const evaluationsByRow = groupByRow({ evaluations: results.evaluations, evaluatorFilter });

    // Comparison evaluator verdicts: keyed to row, not (row, target).
    // They follow rows that survive filter and limit.
    const rowIndependentEvaluations = rowIndependentOf({ results, evaluatorFilter, target });

    // Determine evaluator columns to show, capped at 3 to keep table readable
    const evaluatorNames = evaluatorFilter
      ? [evaluatorFilter]
      : Array.from(new Set(results.evaluations.map((e) => e.evaluator))).slice(0, 3);

    // Narrowing order: --target first (its rows, evaluations and comparison verdicts),
    // then --index/--exclude-index, then --filter failed judged on what remains.
    const repeat = Math.max(results.repeat ?? 1, 1);
    let rows = results.dataset
      .filter((entry) => ofTarget({ targetId: entry.targetId, target }))
      .map((entry) => ({
        entry,
        evaluations: evaluationsByRow.get(rowKey(entry.index, entry.targetId)) ?? [],
      }));
    const missingIndex = missingRowsOf({ results, target, keep: selection.keep, repeat });
    rows = selectByIndex({ rows, selection, repeat });
    if (filter === "failed") {
      rows = keepFailedRows({ rows, rowIndependentEvaluations });
    }

    const totalMatching = rows.length;

    // `--limit` shortens table only, never the answer.
    // Agents computing rates from the payload need every row.
    const shownRows = rows.slice(0, limit);
    const tableTruncated = rows.length > limit;

    // Carry a row-independent evaluation only when its row is in the answer,
    // so a verdict never describes a row the caller cannot see.
    const returnedIndices = new Set(rows.map((row) => row.entry.index));
    const returnedRowIndependent = rowIndependentEvaluations.filter((evaluation) =>
      returnedIndices.has(evaluation.index),
    );

    return {
      data: {
        ...results,
        dataset: rows.map((row) => withDatasetRow({ item: row.entry, repeat })),
        evaluations: [
          ...rows.flatMap((row) => row.evaluations.map(besideTraceOf(row.entry))),
          ...returnedRowIndependent,
        ].map((evaluation) => withDatasetRow({ item: evaluation, repeat })),
        completeness,
        meta: {
          /** False while the platform is still storing the run, or the run has not ended. */
          complete: completeness.complete,
          totalMatching,
          /** Rows in `dataset`. Equal to `totalMatching`: the answer is whole. */
          returned: rows.length,
          /** `--limit` applies to the printed table only. */
          tableLimit: limit,
          tableTruncated,
          /**
           * "explicit" if --run-id was passed, "latest-at-call-time" otherwise.
           * Two calls either side of a new run give different numbers.
           */
          runSelection: options.runId?.trim() ? "explicit" : "latest-at-call-time",
          filter,
          evaluator: evaluatorFilter ?? null,
          index: selection.keep,
          excludeIndex: selection.drop,
          /** Rows `--index` named that some target or repetition holds no entry for. */
          missingIndex,
          target,
        },
      },
      table: () =>
        printResultsTable({
          runStatus,
          shownRows,
          filter,
          narrowedByIndex: isNarrowed({ selection, target }),
          evaluatorNames,
          tableTruncated,
          totalMatching,
          repeat,
        }),
    };
  } catch (error) {
    failSpinner({ spinner, error, action: "fetch experiment results" });
    process.exit(1);
  }
};
