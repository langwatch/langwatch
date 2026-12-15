import {
  applyRunEvent,
  carriedOverCells,
  type EvaluationV3Event,
  emptyRunResultsDraft,
  mergeRunResults,
} from "@langwatch/experiment-contract";

import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";
import { ExperimentCarriedBoardService } from "../../services/experiment-carried-board.service.ts";
import { ExperimentResultDispatchService } from "../../services/experiment-result-dispatch.service.ts";

const TENANT = "project_1";
const EXPERIMENT = "experiment_1";
const dispatches = ExperimentResultDispatchService.create();

type TargetResultEvent = Extract<EvaluationV3Event, { type: "target_result" }>;

/** The cell as the run that produced it stores it. */
export function storedByLiveRun({
  event,
  datasetEntry,
}: {
  event: TargetResultEvent;
  datasetEntry: Record<string, unknown>;
}): StoredResultCell {
  const dispatch = dispatches.findTargetResultDispatch({
    tenantId: TENANT,
    runId: "run_live",
    experimentId: EXPERIMENT,
    event,
    datasetEntry,
    occurredAt: 1,
  });
  if (!dispatch) throw new Error("The live event produced no row");
  return {
    rowIndex: dispatch.index,
    targetId: dispatch.targetId,
    traceId: dispatch.traceId ?? null,
    entry: dispatch.entry,
    predicted: dispatch.predicted as Record<string, unknown> | null,
  };
}

/**
 * The cell as the next run stores it after carrying the board: the same event folded into the
 * board's results, copied through `copy` (Postgres JSONB in the integration test), read back as
 * carried cells and rebuilt by the carried-board service.
 */
export async function storedByCarryOver({
  event,
  datasetEntry,
  copy,
}: {
  event: TargetResultEvent;
  datasetEntry: Record<string, unknown>;
  copy: (board: unknown) => Promise<unknown>;
}): Promise<StoredResultCell> {
  const draft = emptyRunResultsDraft();
  applyRunEvent({ draft, event });
  const board = mergeRunResults({ draft, plan: { mode: "replace" } });
  const results = (await copy(board)) as typeof board;
  const cells = carriedOverCells({ results, coveredCells: new Set() });
  const datasetRows: Record<string, unknown>[] = [];
  datasetRows[event.rowIndex] = datasetEntry;
  const { targetResults } = ExperimentCarriedBoardService.create({
    dispatches,
  }).buildCarriedOverDispatches({
    tenantId: TENANT,
    runId: "run_next",
    experimentId: EXPERIMENT,
    cells,
    datasetRows,
    evaluatorNameFor: () => null,
    occurredAt: 2,
  });
  const dispatch = targetResults.find((item) => item.targetId === event.targetId);
  if (!dispatch) throw new Error("The carry-over produced no row");
  return {
    rowIndex: dispatch.index,
    targetId: dispatch.targetId,
    traceId: dispatch.traceId ?? null,
    entry: dispatch.entry,
    predicted: dispatch.predicted as Record<string, unknown> | null,
  };
}

/** What Postgres JSONB does to an object: shorter keys first, then by bytes. */
export function reorderLikeJsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderLikeJsonb);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .toSorted(([a], [b]) => a.length - b.length || Number(a > b) - Number(a < b))
        .map(([key, member]) => [key, reorderLikeJsonb(member)]),
    );
  }
  return value;
}

export const sampleEvent = (overrides: Partial<TargetResultEvent> = {}): TargetResultEvent => ({
  type: "target_result",
  rowIndex: 2,
  targetId: "target_a",
  output: {
    text: "Réponse Zażółć",
    usage: { total: 7, input: 3 },
    list: ["b", { z: 1, a: 2 }],
    score: 1.5,
  },
  traceId: "trace_1",
  ...overrides,
});

export const sampleEntry = { question: "Zażółć", nested: { z: 1, a: [3, { b: 1, a: 2 }] }, n: 1.5 };
