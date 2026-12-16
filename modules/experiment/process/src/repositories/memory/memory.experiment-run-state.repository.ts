import type { Projection, ProjectionStoreWriteContext } from "@langwatch/eventing";
import { BaseMemoryProjectionStore } from "@langwatch/eventing";

import type { ExperimentRunStateRepository } from "../experiment-run-state.repository.ts";

export class MemoryExperimentRunStateRepository<ProjectionType extends Projection = Projection>
  extends BaseMemoryProjectionStore<ProjectionType>
  implements ExperimentRunStateRepository<ProjectionType>
{
  static create<
    ProjectionType extends Projection = Projection,
  >(): MemoryExperimentRunStateRepository<ProjectionType> {
    return new MemoryExperimentRunStateRepository<ProjectionType>();
  }

  deleteProjection(aggregateId: string, context: ProjectionStoreWriteContext): Promise<void> {
    this.store.delete(this.getKey(context.tenantId, aggregateId));
    return Promise.resolve();
  }

  protected getKey(tenantId: string, aggregateId: string): string {
    return `${tenantId}:${aggregateId}`;
  }
}
