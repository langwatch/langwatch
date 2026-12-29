/** Which cells a reload filled while a run was still followed. */
import type { EvaluationResults } from "../types.ts";

/** One part of the table a run fills: a target's cell, or one evaluator's verdict in it. */
export type ResultCell = { rowIndex: number; targetId: string; evaluatorId?: string | undefined };

const contentOf = ({ rowIndex, targetId, evaluatorId }: ResultCell, results: EvaluationResults) =>
  evaluatorId === undefined
    ? [results.targetOutputs[targetId]?.[rowIndex], results.errors[targetId]?.[rowIndex]]
    : [results.evaluatorResults[targetId]?.[evaluatorId]?.[rowIndex]];

/** The trace of the cell's output: each run has its own, so it tells two equal outputs apart. */
const traceOf = ({ rowIndex, targetId }: ResultCell, results: EvaluationResults) =>
  results.targetMetadata[targetId]?.[rowIndex]?.traceId;

/** While another rerun of the verdict goes on, what the cell held before is not known. */
const isRunning = (part: unknown): boolean =>
  typeof part === "object" && part !== null && "status" in part && part.status === "running";

/**
 * Whether a load brought this cell something the table did not hold before the run started: a
 * newer run wrote it, since a run writes its own results only once it ended.
 */
export const wasFilledByLoad = ({
  cell,
  before,
  loaded,
}: {
  cell: ResultCell;
  before: EvaluationResults;
  loaded: EvaluationResults;
}): boolean => {
  const content = contentOf(cell, loaded);
  const held = contentOf(cell, before);
  if (content.every((part) => part == null) || held.some(isRunning)) return false;
  return (
    traceOf(cell, loaded) !== traceOf(cell, before) ||
    JSON.stringify(content) !== JSON.stringify(held)
  );
};
