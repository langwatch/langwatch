/**
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryModelDefaultRepository } from "../../memory/memory.model-default.repository.ts";
import { MemoryModelProviderDatabase } from "../../memory/memory.model-provider.database.ts";
import type { ModelDefaultRepository } from "../../model-default.repository.ts";
import { PrismaModelDefaultRepository } from "../prisma.model-default.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const suffix = randomUUID();
const organizationId = `org-default-count-${suffix}`;

function countsByModel({
  repository,
  organizationId,
}: {
  repository: Pick<ModelDefaultRepository, "save" | "countByModel">;
  organizationId: string;
}): void {
  /** @scenario "Saved models are counted across every project from what still runs" */
  it("counts a config once per model, whichever roles name it", async () => {
    const model = `openai/${randomUUID()}`;
    const configs: Record<string, string>[] = [
      { DEFAULT: model, FAST: model },
      { FAST: model },
      { DEFAULT: "openai/gpt-5.4" },
    ];
    for (const config of configs) {
      await repository.save({
        id: randomUUID(),
        organizationId,
        config,
        scopes: [{ scopeType: "PROJECT", scopeId: randomUUID() }],
        authorId: null,
      });
    }

    await expect(repository.countByModel({ models: [model] })).resolves.toEqual([
      { model, organizationId, configs: 2 },
    ]);
  });
}

describe.skipIf(!databaseUrl)("given default model configs in Postgres", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("model-default-count-integration"),
  }).connect(
    PrismaConfigService.create().resolve({ databaseUrl: databaseUrl ?? "", log: ["error"] }),
  );
  const prisma = connection.client;

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: organizationId, name: organizationId, slug: organizationId },
    });
  });

  afterAll(async () => {
    await prisma.modelDefaultConfig.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  countsByModel({ repository: PrismaModelDefaultRepository.create(prisma), organizationId });
});

describe("given default model configs in memory", () => {
  const database = MemoryModelProviderDatabase.create();
  countsByModel({ repository: MemoryModelDefaultRepository.create({ database }), organizationId });
});
