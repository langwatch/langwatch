import { PlacementRepository } from "../placement.repository.ts";

/** A memory process holds no ClickHouse, so it has no placement but the ones it is given. */
export class MemoryPlacementRepository extends PlacementRepository {
  private constructor(private readonly placementIds: readonly string[]) {
    super();
  }

  static create({
    placementIds = [],
  }: {
    placementIds?: readonly string[];
  } = {}): MemoryPlacementRepository {
    return new MemoryPlacementRepository(placementIds);
  }

  findPlacementIds(): readonly string[] {
    return this.placementIds;
  }
}
