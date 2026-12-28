/** The placements this deployment can reach: ClickHouse databases many organizations share. */
export abstract class PlacementRepository {
  /** Their ids, in order of name; none on a deployment that routes to no placement. */
  abstract findPlacementIds(): readonly string[];
}

/** What the move task recorded of a placement: `clickhouse-move-group --prepare`. */
export abstract class PlacementPreparationRepository {
  /** Whether its tables have the shape of the shared server's, so organizations can move there. */
  abstract isPrepared(input: { placementId: string }): Promise<boolean>;
}
