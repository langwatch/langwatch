import { createTenantId } from "@langwatch/eventing";

import { MemoryExperimentRunRepository } from "../../repositories/memory/memory.experiment-run.repository.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../repositories/memory/memory.experiment.repositories.ts";
import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";

export const PROJECT = "project_1";
export const EXPERIMENT = "experiment_1";

/** The memory twin of the run history, empty, for a suite to seed with the cells runs stored. */
export const newRunHistory = (): MemoryExperimentRunRepository =>
  MemoryExperimentRunRepository.create({
    workflowVersions: MemoryExperimentWorkflowVersionRepository.create(),
  });

/** A cell a run stored, as the run's result projection writes it; later `at` is newer. */
export async function storeCell({
  rows,
  runId,
  cell,
  at = 0,
  experimentId = EXPERIMENT,
  tenantId = PROJECT,
}: {
  rows: MemoryExperimentRunRepository;
  runId: string;
  cell: StoredResultCell;
  at?: number;
  experimentId?: string;
  tenantId?: string;
}): Promise<void> {
  await rows.itemStore().append(
    {
      ProjectionId: `${experimentId}:${runId}:${cell.rowIndex}:${cell.targetId}`,
      TenantId: tenantId,
      RunId: runId,
      ExperimentId: experimentId,
      RowIndex: cell.rowIndex,
      TargetId: cell.targetId,
      ResultType: "target",
      DatasetEntry: JSON.stringify(cell.entry),
      Predicted: cell.predicted === null ? null : JSON.stringify(cell.predicted),
      TargetCost: null,
      TargetDurationMs: null,
      TargetError: null,
      TargetDomainError: null,
      TraceId: cell.traceId,
      EvaluatorId: null,
      EvaluatorName: null,
      EvaluationStatus: "",
      Score: null,
      Label: null,
      Passed: null,
      EvaluationDetails: null,
      EvaluationCost: null,
      EvaluationInputs: null,
      EvaluationDurationMs: null,
      CarriedOver: 0,
      OccurredAt: new Date(at),
    },
    { aggregateId: runId, tenantId: createTenantId(tenantId) },
  );
}
