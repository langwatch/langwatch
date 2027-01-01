import { z } from "zod";

import { EXPERIMENT_RUN_EVENT_TYPES } from "./experiment-run-event-types.rules.ts";
import { makeExperimentRunKey, parseExperimentRunKey } from "./experiment-run-key.rules.ts";

/** One target's result on one dataset row of a run. */
export interface ExperimentRunCell {
  readonly experimentId: string;
  readonly runId: string;
  readonly index: number;
  readonly targetId: string;
}

/** A comparison's inputs hold other targets' outputs, under these fields. */
export const COMPARISON_INPUT_FIELDS = ["candidates", "candidate_a_output", "candidate_b_output"];

/** Only what matching a verdict to its cell needs, so an older event shape still matches. */
const storedVerdictSchema = z.object({
  id: z.string(),
  aggregateId: z.string(),
  type: z.literal(EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT),
  data: z.object({
    index: z.number(),
    targetId: z.string(),
    inputs: z.record(z.string(), z.unknown()).nullish(),
  }),
});

const storedTargetResultSchema = z.object({
  id: z.string(),
  aggregateId: z.string(),
  type: z.literal(EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT),
  data: z.object({
    index: z.number(),
    targetId: z.string(),
    traceId: z.string().nullish(),
  }),
});

type StoredVerdict = z.infer<typeof storedVerdictSchema>;
type StoredTargetResult = z.infer<typeof storedTargetResultSchema>;
type StoredRunResult = StoredVerdict | StoredTargetResult;

/** Accepts a run's target results and evaluator results, all an erasure reads of a run. */
export const isRunResult = (event: unknown): event is StoredRunResult =>
  storedVerdictSchema.validate(event) || storedTargetResultSchema.validate(event);

/** The cells whose target result names one of these traces: a run without rows has only these. */
export function cellsOfTraces({
  results,
  traceIds,
}: {
  results: readonly StoredRunResult[];
  traceIds: readonly string[];
}): ExperimentRunCell[] {
  return results.flatMap(({ aggregateId, type, data }) =>
    type === EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT &&
    "traceId" in data &&
    data.traceId != null &&
    traceIds.includes(data.traceId)
      ? [{ ...parseExperimentRunKey(aggregateId), index: data.index, targetId: data.targetId }]
      : [],
  );
}

export const runKeyOfCell = (cell: ExperimentRunCell): string =>
  makeExperimentRunKey(cell.experimentId, cell.runId);

/** Per run key, the ids of the verdict events an erasure takes; a run without any has none. */
export type VerdictIdsByRun = ReadonlyMap<string, readonly string[]>;

/** Everything the attempts of one erasure recorded, each run and verdict once. */
export function verdictsByRun(
  records: readonly {
    runKeys: readonly string[];
    verdicts?: readonly { runKey: string; eventIds: readonly string[] }[] | undefined;
  }[],
): VerdictIdsByRun {
  const byRun = new Map<string, Set<string>>();
  for (const { runKeys, verdicts = [] } of records) {
    for (const runKey of runKeys) byRun.set(runKey, byRun.get(runKey) ?? new Set());
    for (const { runKey, eventIds } of verdicts) {
      byRun.set(runKey, new Set([...(byRun.get(runKey) ?? []), ...eventIds]));
    }
  }
  return new Map([...byRun].map(([runKey, eventIds]) => [runKey, [...eventIds]]));
}

/**
 * Accepts the evaluator results an erasure of these cells takes (ADR-217 §12): a verdict names no
 * trace, but its inputs are the cell's output. A comparison is judged under its own target over
 * the row's outputs, so one on an erased cell's row goes too.
 */
export function verdictOnCells({
  cells,
}: {
  cells: readonly ExperimentRunCell[];
}): (event: unknown) => event is StoredVerdict {
  const rows = new Set(cells.map((cell) => `${runKeyOfCell(cell)}\n${cell.index}`));
  const targets = new Set(
    cells.map((cell) => `${runKeyOfCell(cell)}\n${cell.index}\n${cell.targetId}`),
  );
  return (event): event is StoredVerdict => {
    const parsed = storedVerdictSchema.safeParse(event);
    if (!parsed.success) return false;
    const { aggregateId, data } = parsed.data;
    const row = `${aggregateId}\n${data.index}`;
    if (targets.has(`${row}\n${data.targetId}`)) return true;
    const inputs = data.inputs ?? {};
    return rows.has(row) && COMPARISON_INPUT_FIELDS.some((field) => field in inputs);
  };
}
