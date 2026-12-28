/** The placements this deployment can reach: ClickHouse databases many organizations share. */
export abstract class PlacementRepository {
  /** Their ids, in order of name; none on a deployment that routes to no placement. */
  abstract findPlacementIds(): readonly string[];
}
