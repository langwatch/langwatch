import type {
  ProjectionStoreContext,
  StoredProjection,
  StoredProjectionRead,
} from "@langwatch/eventing";

import type {
  PiiRedactionSpendTotalRepository,
  PiiRedactionSpendTotalState,
} from "../pii-redaction-spend-total.repository.ts";

/** The memory twin of `PrismaPiiRedactionSpendTotalRepository`, keyed as the projection keys. */
export class MemoryPiiRedactionSpendTotalRepository implements PiiRedactionSpendTotalRepository {
  private readonly rows = new Map<string, StoredProjection<PiiRedactionSpendTotalState>>();

  static create(): MemoryPiiRedactionSpendTotalRepository {
    return new MemoryPiiRedactionSpendTotalRepository();
  }

  private constructor() {}

  async get(key: string): Promise<StoredProjectionRead<PiiRedactionSpendTotalState>> {
    const projection = this.rows.get(key);
    return projection ? { kind: "folded", projection } : { kind: "empty" };
  }

  async store(
    projection: StoredProjection<PiiRedactionSpendTotalState>,
    context: ProjectionStoreContext,
  ): Promise<void> {
    this.rows.set(context.key ?? context.aggregateId, projection);
  }

  async findTotal({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ spentNanoUsd: number }> {
    return { spentNanoUsd: this.rows.get(organizationId)?.state.spentNanoUsd ?? 0 };
  }
}
