/**
 * A LangWatch API key's managed model key is product-managed: the stored create path refuses a
 * budget scoped to it, so only its project, team and organisation budgets cap it (issue #10846).
 * @vitest-environment node
 * @see specs/ai-gateway/public-rest-api.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaGatewayBudgetRepository } from "../prisma.gateway-budget.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("a budget on a LangWatch API key's managed model key", () => {
  const namespace = `gateway-managed-key-budget-${nanoid(8)}`;
  const organizationId = `${namespace}-org`;
  const managedKeyId = `lwm_${namespace}-project`;

  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:gateway:test:managed-key-budget"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: organizationId, name: organizationId, slug: organizationId },
    });
    await prisma.virtualKey.create({
      data: {
        id: managedKeyId,
        organizationId,
        name: "LangWatch models",
        hashedSecret: `hash_${namespace}`,
        displayPrefix: "lw_vk_",
        createdById: "system",
        purpose: "LANGWATCH_MODELS",
      },
    });
  });

  afterAll(async () => {
    await prisma.gatewayBudget.deleteMany({ where: { organizationId } });
    await prisma.virtualKey.deleteMany({ where: { id: managedKeyId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  /** @scenario A budget on a LangWatch API key's managed model key cannot be set */
  it("is refused as an unknown key and no budget row is written", async () => {
    const budgets = PrismaGatewayBudgetRepository.create(prisma);

    const created = budgets.create({
      organizationId,
      scope: { kind: "VIRTUAL_KEY", virtualKeyId: managedKeyId },
      name: "models cap",
      window: "MONTH",
      limitUsd: "1",
      onBreach: "BLOCK",
      actorUserId: "user_1",
    });

    await expect(created).rejects.toMatchObject({ code: "virtual_key_not_found" });
    expect(await prisma.gatewayBudget.count({ where: { organizationId } })).toBe(0);
  });
});
