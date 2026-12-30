import type {
  ErasedStateContext,
  FoldProjectionStore,
  ProjectionStoreContext,
  FoldStateRead,
} from "@langwatch/eventing";

import type { ExperimentRunStateRepository } from "../repositories/experiment-run-state.repository.ts";
import { EXPERIMENT_RUN_PROJECTION_VERSIONS } from "../rules/experiment-run-event-types.rules.ts";
import { hasExperiment, parseExperimentRunKey } from "../rules/experiment-run-key.rules.ts";
import { hasRunActivity } from "../rules/experiment-run-state.rules.ts";
import type {
  ExperimentRunState,
  ExperimentRunStateData,
} from "./experiment-run-state.projection.ts";

/**
 * The FoldProjectionStore for experiment run state.
 * Dumb read/write — state IS the data.
 */
export class ExperimentRunStateStore implements FoldProjectionStore<ExperimentRunStateData> {
  private constructor(private readonly repository: ExperimentRunStateRepository) {}

  static create(options: { repository: ExperimentRunStateRepository }): ExperimentRunStateStore {
    return new ExperimentRunStateStore(options.repository);
  }

  async store(state: ExperimentRunStateData, context: ProjectionStoreContext): Promise<void> {
    // Extract raw experimentId and runId from the composite aggregate key
    // so that RunId and ExperimentId are always populated consistently,
    // even before the "started" event sets them via apply().
    // This prevents the split-row bug where ExperimentId mutates from ""
    // to the real value between writes.
    const { experimentId, runId } = parseExperimentRunKey(context.aggregateId);
    // A run without an experiment stores no row, as main skipped its ClickHouse writes (§9).
    if (!hasExperiment(experimentId)) return;
    // A run refused before its start has no row, as main had none.
    if (!hasRunActivity(state)) return;

    const stateWithKeys: ExperimentRunStateData = {
      ...state,
      RunId: runId,
      ExperimentId: experimentId,
    };

    const projection: ExperimentRunState = {
      id: context.aggregateId,
      aggregateId: context.aggregateId,
      tenantId: context.tenantId,
      version: EXPERIMENT_RUN_PROJECTION_VERSIONS.RUN_STATE,
      data: stateWithKeys,
    };

    // The tenant's retention goes with the row, as it does for the run's items.
    await this.repository.storeProjection(projection, {
      tenantId: context.tenantId,
      ...(context.retentionPolicy
        ? { metadata: { retentionPolicy: context.retentionPolicy } }
        : {}),
    });
  }

  async get(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<FoldStateRead<ExperimentRunStateData>> {
    const projection = await this.repository.findProjection(aggregateId, {
      tenantId: context.tenantId,
    });

    if (!projection) return { kind: "empty" };

    return { kind: "folded", state: projection.data as ExperimentRunStateData };
  }

  async delete(aggregateId: string, context: ErasedStateContext): Promise<void> {
    await this.repository.deleteProjection(aggregateId, {
      tenantId: context.tenantId,
      erasureId: context.erasureId,
    });
  }
}
