/** How experiments are answered: their ids, their order and the sizes of their measured runs. */
import { createHash } from "node:crypto";

import {
  isHumanReadableId,
  type ExperimentKind,
  type ExperimentRunSize,
  type ExperimentRunSizes,
  type ExperimentRunTotals,
} from "@langwatch/experiment-contract";
import {
  StaffFunctionBadCursorError,
  type STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { isoOfMs } from "./staff-access-function.rules.ts";

type Answer = StaffAccessFunctionOutput<keyof typeof STAFF_ACCESS_EXPERIMENT_FUNCTIONS>;
type ExperimentAnswer = Answer["items"][number];
type RunAnswer = NonNullable<Answer["runs"]>[number];

/** A KSUID of ours, which starts with the zeros of its time, after `experiment_` or on its own. */
const ENVIRONMENT = "(?:(?:dev|test|local|staging)_)?";
const KSUID = new RegExp(
  `^${ENVIRONMENT}(?:experiment_)?${ENVIRONMENT}(?:(?:experiment|workflow|eval)_)?000[A-Za-z0-9]{26}$`,
);
/** Longer than any real epoch-millisecond time, so keys compare as text. */
const TIME_DIGITS = 16;
const LATEST_TIME = 8_640_000_000_000_000;

/** An id LangWatch made; a stable digest of one a caller chose, which could be any text. */
export function answeredIdOf(id: string): string {
  const isOurs = KSUID.test(id) || isHumanReadableId(id);
  return isOurs ? id : `other:${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}

/** Whether an experiment is the one named, by its stored id or the id it is answered under. */
export function isNamedExperiment({
  kind,
  named,
}: {
  kind: ExperimentKind;
  named: string;
}): boolean {
  return kind.id === named || answeredIdOf(kind.id) === named;
}

/** How a listing is ordered: by the last run as of the moment its first page was read, or by id. */
export type ExperimentOrder = Readonly<{ by: "lastRun"; asOfMs: number }> | Readonly<{ by: "id" }>;

const CURSOR_KEY = /^(?:id|run:(\d{16}))\/./;

/** @throws {StaffFunctionBadCursorError} for a key no page of experiments ended on */
export function orderOfKey(key: string): ExperimentOrder {
  const found = CURSOR_KEY.exec(key);
  if (!found) throw new StaffFunctionBadCursorError();
  return found[1] === undefined ? { by: "id" } : { by: "lastRun", asOfMs: Number(found[1]) };
}

/** Sorts by id, or the latest run first with an experiment without runs after every other. */
export function orderKeyOf({
  kind,
  order,
  lastRunAt = 0,
}: {
  kind: ExperimentKind;
  order: ExperimentOrder;
  /** The last run by the order's moment. */
  lastRunAt?: number | undefined;
}): string {
  if (order.by === "id") return `id/${answeredIdOf(kind.id)}`;
  const age = LATEST_TIME - Math.max(0, lastRunAt);
  return `run:${digitsOf(order.asOfMs)}/${digitsOf(age)}/${answeredIdOf(kind.id)}`;
}

const digitsOf = (ms: number): string => String(ms).padStart(TIME_DIGITS, "0");

export function experimentAnswerOf({
  kind,
  totals,
  isCounted,
  sizes,
}: {
  kind: ExperimentKind;
  totals: ExperimentRunTotals | undefined;
  /** Whether its runs could be counted at all. */
  isCounted: boolean;
  sizes: ExperimentRunSizes | undefined;
}): ExperimentAnswer {
  const runs = sizes?.runs ?? [];
  const most = (read: (run: ExperimentRunSize) => number) => Math.max(0, ...runs.map(read));
  return {
    experimentId: answeredIdOf(kind.id),
    type: kind.type,
    runs: totals?.runs ?? 0,
    measuredRuns: runs.length,
    capped: !isCounted || (sizes?.capped ?? false),
    unfinishedRuns: totals?.unfinishedRuns ?? 0,
    running: totals?.running ?? false,
    lastRunAt: totals ? isoOfMs(totals.lastRunAt) : null,
    rowsPerRunP95: p95Of(runs.map((run) => run.rows).filter((rows) => rows > 0)),
    rowsPerRunMax: most((run) => run.rows),
    targets: most((run) => run.targets),
    evaluators: most((run) => run.evaluators),
    metadataKeys: most((run) => run.metadataKeys),
    targetsBytes: most((run) => run.targetsBytes),
    itemsBytes: most((run) => run.itemsBytes),
    biggestCellBytes: most((run) => run.biggestCellBytes),
  };
}

export function runAnswerOf(run: ExperimentRunSize): RunAnswer {
  return {
    runId: answeredIdOf(run.runId),
    createdAt: isoOfMs(run.createdAt),
    updatedAt: isoOfMs(run.updatedAt),
    finishedAt: run.finishedAt === null ? null : isoOfMs(run.finishedAt),
    stoppedAt: run.stoppedAt === null ? null : isoOfMs(run.stoppedAt),
    rows: run.rows,
    targets: run.targets,
    evaluators: run.evaluators,
    metadataKeys: run.metadataKeys,
    targetsBytes: run.targetsBytes,
    items: run.items,
    itemsBytes: run.itemsBytes,
    biggestCellBytes: run.biggestCellBytes,
  };
}

/** The nearest-rank 95th percentile of the values; 0 when there are none. */
export function p95Of(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
}
