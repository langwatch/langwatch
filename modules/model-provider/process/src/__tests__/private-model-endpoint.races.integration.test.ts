import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * Real-Postgres coverage for private endpoint writes racing a removal (ADR-203): a binding or
 * endpoint removed meanwhile is never brought back, and no binding outlives its endpoint.
 * @vitest-environment node
 * @see specs/security/org-private-model-endpoints.feature
 */
import { afterAll, describe, expect, it } from "vitest";

import { PrismaPrivateModelEndpointRepository } from "../repositories/prisma/prisma.private-model-endpoint.repository.ts";
import {
  DB_URL,
  createTestPrismaClient,
  testNamespace,
} from "./support/model-provider-integration.support.ts";

describe.skipIf(!DB_URL)("PrismaPrivateModelEndpointRepository races (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const repository = PrismaPrivateModelEndpointRepository.create(prisma);
  const ns = testNamespace("pme-race");
  const organizationId = `org-${ns}`;
  let sequence = 0;
  const id = (prefix: string) => `${prefix}-${ns}-${++sequence}`;

  const endpoint = () => ({
    id: id("pme"),
    organizationId,
    name: "Inference",
    region: "eu-west-1",
    addresses: ["10.20.1.21"],
    port: 443,
    createdById: null,
  });
  const binding = (endpointId: string) => ({
    id: id("pmb"),
    organizationId,
    endpointId,
    hostname: `llm-${sequence}.internal.${ns}.test`,
    createdById: null,
  });

  afterAll(async () => {
    await prisma.privateModelEndpointBinding.deleteMany({ where: { organizationId } });
    await prisma.privateModelEndpoint.deleteMany({ where: { organizationId } });
    await prisma.$disconnect();
  });

  it("refuses a binding to an endpoint already removed, and writes nothing", async () => {
    const removed = await repository.createEndpoint(endpoint());
    await repository.removeEndpoint({ organizationId, id: removed.id });

    await expect(repository.createBinding(binding(removed.id))).rejects.toMatchObject({
      code: "private_model_endpoint_not_found",
    });
    expect(await repository.findBindings({ organizationId })).toEqual([]);
  });

  it("does not bring back a binding removed before its update", async () => {
    const target = await repository.createEndpoint(endpoint());
    const bound = await repository.createBinding(binding(target.id));
    await repository.removeBinding({ organizationId, id: bound.id });

    await expect(
      repository.updateBinding({ ...bound, hostname: "moved.internal.test" }),
    ).rejects.toMatchObject({ code: "private_model_endpoint_not_found" });
    expect(await repository.findBinding({ organizationId, id: bound.id })).toBeNull();
  });

  it("does not bring back an endpoint removed before its update", async () => {
    const removed = await repository.createEndpoint(endpoint());
    await repository.removeEndpoint({ organizationId, id: removed.id });

    await expect(repository.updateEndpoint({ ...removed, port: 8443 })).rejects.toMatchObject({
      code: "private_model_endpoint_not_found",
    });
    expect(await repository.findEndpoint({ organizationId, id: removed.id })).toBeNull();
  });

  it("never leaves a binding behind when a bind and a removal of its endpoint race", async () => {
    for (let round = 0; round < 10; round++) {
      const racing = await repository.createEndpoint(endpoint());
      await Promise.allSettled([
        repository.createBinding(binding(racing.id)),
        repository.removeEndpoint({ organizationId, id: racing.id }),
      ]);
      const orphans = (await repository.findBindings({ organizationId })).filter(
        (row) => row.endpointId === racing.id,
      );
      expect(orphans).toEqual([]);
    }
  });
});
