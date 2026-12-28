/**
 * The saved workbench a run by slug starts from: its state, the body's run inputs and the
 * data they load, with main's refusals. A run over a pinned dataset version also gets the
 * board row each of its rows writes back to (specs/experiments-v3/dataset-version-pin.feature).
 */
import {
  ExperimentEvaluationInputError,
  ExperimentNotFoundError,
  InvalidExperimentConfigurationError,
  persistedEvaluationsV3StateSchema,
  runsSavedDataset,
  type CarriedOverCell,
  type EvaluationsV3State,
  type ExecutionScope,
  type SavedRunRequest,
  type SeedTargetOutputs,
  targetsInScope,
  type runInputsBodySchema,
} from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import type { z } from "zod";

import {
  repeatedRows,
  repeatedScope,
  runRepeatOf,
} from "../../../rules/experiment-execution-data.rules.ts";
import { datasetVersionAuthorFrom } from "../../../rules/experiment-workbench-actor.rules.ts";
import { ExperimentBoardRowsService } from "../../../services/experiment-board-rows.service.ts";
import type { LoadedExecutionData } from "../../../services/experiment-execution-data.service.ts";
import {
  ExperimentSavedStateExecutionService,
  type SavedStateExecution,
} from "../../../services/experiment-saved-state-execution.service.ts";
import type { ExperimentService } from "../../../services/experiment.service.ts";
import type { WorkbenchRunPipeline } from "./experiment-workbench-pipeline-run.service.ts";

const logger = createLogger("langwatch:experiments-v3");

export interface SavedRunPreparation {
  experimentId: string;
  state: EvaluationsV3State;
  data: LoadedExecutionData;
  scope: ExecutionScope;
  runInputs: z.infer<typeof runInputsBodySchema>;
  boardRowIndices?: (number | null)[];
  carriedOverCells: CarriedOverCell[];
  /** The board's outputs a comparison in the run reads instead of running their columns again. */
  seedTargetOutputs?: SeedTargetOutputs;
  /** How many times every dataset row runs; absent runs each once. */
  repeat?: number;
}

/** Refuses a column or row the workbench lacks, so a wrong name never starts an empty run. */
function refuseUnknownScope({
  scope,
  targetIds,
  rowCount,
}: {
  scope: ExecutionScope;
  targetIds: string[];
  rowCount: number;
}): void {
  const columns = targetsInScope(scope).filter((id) => !targetIds.includes(id));
  if (columns.length > 0) {
    throw new ExperimentEvaluationInputError({
      status: 400,
      reason: `This workbench has no column ${columns.join(", ")}. Its columns are: ${targetIds.join(", ") || "none"}`,
    });
  }
  const rowIndices = "rowIndices" in scope ? (scope.rowIndices ?? []) : [];
  const rows = rowIndices.filter((rowIndex) => rowIndex >= rowCount);
  if (rows.length > 0) {
    throw new ExperimentEvaluationInputError({
      status: 400,
      reason: `The dataset has no row ${rows.join(", ")}. It has ${rowCount} rows, counted from 0`,
    });
  }
}

/** A dataset_version needs a saved dataset to read: the body's dataset_id or a saved active one. */
function refuseVersionWithoutSavedDataset({
  state,
  runInputs,
}: {
  state: z.infer<typeof persistedEvaluationsV3StateSchema>;
  runInputs: z.infer<typeof runInputsBodySchema>;
}): void {
  if (runInputs.dataset_version === undefined || runInputs.dataset_id !== undefined) return;
  const active = state.datasets.find((dataset) => dataset.id === state.activeDatasetId);
  if (active?.type === "saved" && active.datasetId) return;
  throw new ExperimentEvaluationInputError({
    status: 400,
    reason:
      "A dataset_version names a saved dataset's version, and this run reads no saved dataset",
  });
}

/** The scope the caller names, refused where the board lacks it, or else the one in the body. */
function runScopeOf({
  scope,
  runInputs,
  prepared,
}: {
  scope: ExecutionScope | undefined;
  runInputs: z.infer<typeof runInputsBodySchema>;
  prepared: SavedStateExecution;
}): ExecutionScope {
  if (scope) {
    refuseUnknownScope({
      scope,
      targetIds: prepared.state.targets.map(({ id }) => id),
      rowCount: prepared.datasetRows.length,
    });
    return scope;
  }
  return runInputs.row_indices
    ? { type: "rows", rowIndices: runInputs.row_indices }
    : { type: "full" };
}

export class ExperimentSavedRunPreparationService {
  private constructor(private readonly experiments: ExperimentService) {}

  static create({
    experiments,
  }: {
    experiments: ExperimentService;
  }): ExperimentSavedRunPreparationService {
    return new ExperimentSavedRunPreparationService(experiments);
  }

  async prepare({
    input,
    runs,
  }: {
    input: SavedRunRequest;
    runs: WorkbenchRunPipeline;
  }): Promise<SavedRunPreparation> {
    const { projectId, slug } = input;
    const savedExperiment = await this.experiments.findBySlugAndType({
      projectId,
      slug,
      type: "EVALUATIONS_V3",
    });
    if (!savedExperiment) throw new ExperimentNotFoundError(slug);

    const parseResult = persistedEvaluationsV3StateSchema.safeParse(savedExperiment.workbenchState);
    if (!parseResult.success) {
      logger.error({ slug, errors: parseResult.error.issues }, "Invalid workbenchState");
      throw new InvalidExperimentConfigurationError(slug);
    }
    if (!parseResult.data.datasets[0]) {
      throw new ExperimentEvaluationInputError({ status: 400, reason: "No dataset configured" });
    }
    const savedState = ExperimentSavedStateExecutionService.create();
    const runInputs = savedState.parseRunInputs({ body: input.body });
    refuseVersionWithoutSavedDataset({ state: parseResult.data, runInputs });
    const prepared = await savedState.prepareSavedStateExecution({
      experiments: this.experiments,
      services: runs.services,
      projectId,
      slug,
      runInputs: {
        data: runInputs.data,
        datasetId: runInputs.dataset_id,
        ...(runInputs.dataset_version !== undefined
          ? { datasetVersion: runInputs.dataset_version }
          : {}),
        by: datasetVersionAuthorFrom({ credential: input.credential }),
        parameters: runInputs.parameters,
      },
    });
    const scope = runScopeOf({ scope: input.scope, runInputs, prepared });
    const data: LoadedExecutionData = {
      datasetRows: prepared.datasetRows,
      datasetColumns: prepared.datasetColumns,
      loadedPrompts: prepared.loadedPrompts,
      loadedAgents: prepared.loadedAgents,
      loadedEvaluators: prepared.loadedEvaluators,
      loadedWorkflows: prepared.loadedWorkflows,
      ...(prepared.datasetVersion ? { datasetVersion: prepared.datasetVersion } : {}),
    };
    const repeat = runRepeatOf(runInputs.repeat);
    // The board holds one cell per row, so a repeated run keeps to its own results.
    if (repeat > 1) {
      return {
        experimentId: prepared.experiment.id,
        state: prepared.state,
        data: { ...data, datasetRows: repeatedRows({ rows: prepared.datasetRows, repeat }) },
        scope: repeatedScope({ scope, repeat }),
        runInputs,
        carriedOverCells: [],
        repeat,
      };
    }
    const boardRowIndices = await this.boardRowIndicesOf({ prepared, runInputs, runs, projectId });
    return {
      experimentId: prepared.experiment.id,
      state: prepared.state,
      data,
      scope,
      runInputs,
      ...(boardRowIndices ? { boardRowIndices } : {}),
      // The board's cells belong to the saved dataset's rows; a run of other rows reads none.
      ...(runsSavedDataset(runInputs)
        ? savedState.planSavedRunReuse({
            prepared,
            scope,
            ...(boardRowIndices ? { boardRowIndices } : {}),
          })
        : { carriedOverCells: [] }),
    };
  }

  /** A run over another version than the board shows writes back onto the rows with its ids. */
  private async boardRowIndicesOf({
    prepared,
    runInputs,
    runs,
    projectId,
  }: {
    prepared: SavedStateExecution;
    runInputs: z.infer<typeof runInputsBodySchema>;
    runs: WorkbenchRunPipeline;
    projectId: string;
  }): Promise<(number | null)[] | undefined> {
    if (!prepared.pinnedVersionRowIds || !prepared.datasetVersion) return undefined;
    if (!runsSavedDataset(runInputs)) return undefined;
    return ExperimentBoardRowsService.create({ datasets: runs.services.datasets }).boardRowIndices({
      projectId,
      datasetId: prepared.datasetVersion.datasetId,
      runRowIds: prepared.pinnedVersionRowIds,
    });
  }
}
