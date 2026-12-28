import type {
  Projection,
  ProjectionStore,
  ProjectionStoreReadContext,
  ProjectionStoreWriteContext,
} from "@langwatch/eventing";

export abstract class ExperimentRunStateRepository<
  ProjectionType extends Projection = Projection,
> implements ProjectionStore<ProjectionType> {
  abstract findProjection(
    aggregateId: string,
    context: ProjectionStoreReadContext,
  ): Promise<ProjectionType | null>;

  abstract storeProjection(
    projection: ProjectionType,
    context: ProjectionStoreWriteContext,
  ): Promise<void>;

  /** Deletes the run's row once per erasure and waits for it; its items stay (ADR-217 §12). */
  abstract deleteProjection(
    aggregateId: string,
    context: ProjectionStoreWriteContext & { erasureId: string },
  ): Promise<void>;

  abstract storeProjectionBatch?(
    projections: ProjectionType[],
    context: ProjectionStoreWriteContext,
  ): Promise<void>;
}
