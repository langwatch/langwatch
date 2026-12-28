import type { PrismaClient } from "@langwatch/prisma-client/generated";

import { PlacementPreparationRepository } from "../placement.repository.ts";

type PlacementPreparationDatabase = Pick<PrismaClient, "clickHouseServerMove">;

/** The placement's row among the moves between servers, by its reserved id. */
export class PrismaPlacementPreparationRepository extends PlacementPreparationRepository {
  static create(database: PlacementPreparationDatabase): PrismaPlacementPreparationRepository {
    return new PrismaPlacementPreparationRepository(database);
  }

  private constructor(private readonly database: PlacementPreparationDatabase) {
    super();
  }

  async isPrepared({ placementId }: { placementId: string }): Promise<boolean> {
    const move = await this.database.clickHouseServerMove.findUnique({
      where: { organizationId: placementId },
      select: { preparedAt: true },
    });
    return move !== null && move.preparedAt !== null;
  }
}
