/**
 * Whether a placement is prepared, read from the row the move task writes.
 * @vitest-environment node
 * @see modules/organization/specs/organization-placement.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaPlacementPreparationRepository } from "../prisma.placement-preparation.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaPlacementPreparationRepository.isPrepared", () => {
  const placementId = `placement_${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:placement-preparation"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  afterAll(async () => {
    await prisma.clickHouseServerMove.deleteMany({ where: { organizationId: placementId } });
    await connection.closeOnce();
  });

  /** @scenario "Only the move task's record makes a placement prepared" */
  it("answers no without a row and with one of a move, and yes once it is recorded", async () => {
    const repository = PrismaPlacementPreparationRepository.create(prisma);
    const where = { organizationId: placementId };

    const before = await repository.isPrepared({ placementId });
    await prisma.clickHouseServerMove.create({
      data: { ...where, label: placementId, number: 1, phase: "open" },
    });
    const moved = await repository.isPrepared({ placementId });
    await prisma.clickHouseServerMove.update({ where, data: { preparedAt: new Date() } });

    expect([before, moved, await repository.isPrepared({ placementId })]).toEqual([
      false,
      false,
      true,
    ]);
  });
});
