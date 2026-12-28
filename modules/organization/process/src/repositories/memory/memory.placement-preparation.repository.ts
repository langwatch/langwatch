import { PlacementPreparationRepository } from "../placement.repository.ts";

export class MemoryPlacementPreparationRepository extends PlacementPreparationRepository {
  private constructor(private readonly prepared: ReadonlySet<string>) {
    super();
  }

  static create({
    placementIds = [],
  }: {
    placementIds?: readonly string[];
  } = {}): MemoryPlacementPreparationRepository {
    return new MemoryPlacementPreparationRepository(new Set(placementIds));
  }

  async isPrepared({ placementId }: { placementId: string }): Promise<boolean> {
    return this.prepared.has(placementId);
  }
}
