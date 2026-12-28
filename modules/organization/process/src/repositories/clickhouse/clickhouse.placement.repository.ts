import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";

import { PlacementRepository } from "../placement.repository.ts";

/** The placements among the routes the ClickHouse member was configured with. */
export class ClickHousePlacementRepository extends PlacementRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create({
    clickhouse,
  }: {
    clickhouse: ClickHouseQueryClient;
  }): ClickHousePlacementRepository {
    return new ClickHousePlacementRepository(clickhouse);
  }

  findPlacementIds(): readonly string[] {
    return this.clickhouse.placements();
  }
}
