import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * Real-Postgres coverage for the private endpoint reads every model call depends on (ADR-203):
 * one organization never reads another's endpoints or bindings, and a second binding of a hostname
 * in one organization is refused by the unique index the service maps to a hostname field error.
 * @vitest-environment node
 * @see specs/security/org-private-model-endpoints.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaPrivateModelEndpointRepository } from "../repositories/prisma/prisma.private-model-endpoint.repository.ts";
import {
  DB_URL,
  createTestPrismaClient,
  testNamespace,
} from "./support/model-provider-integration.support.ts";

describe.skipIf(!DB_URL)("PrismaPrivateModelEndpointRepository tenancy (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const repository = PrismaPrivateModelEndpointRepository.create(prisma);
  const ns = testNamespace("pme-tenancy");
  const acme = `org-acme-${ns}`;
  const rival = `org-rival-${ns}`;
  const hostname = `llm.internal.${ns}.test`;

  const endpointOf = (organizationId: string) => ({
    id: `pme-${organizationId}`,
    organizationId,
    name: "Inference",
    region: "eu-west-1",
    addresses: ["10.20.1.21"],
    port: 443,
    createdById: null,
  });
  const bindingOf = (organizationId: string, suffix = "") => ({
    id: `pmb-${organizationId}${suffix}`,
    organizationId,
    endpointId: `pme-${organizationId}`,
    hostname,
    createdById: null,
  });

  beforeAll(async () => {
    for (const organizationId of [acme, rival]) {
      await repository.createEndpoint(endpointOf(organizationId));
      await repository.createBinding(bindingOf(organizationId));
    }
  });

  afterAll(async () => {
    for (const organizationId of [acme, rival]) {
      await prisma.privateModelEndpointBinding.deleteMany({ where: { organizationId } });
      await prisma.privateModelEndpoint.deleteMany({ where: { organizationId } });
    }
    await prisma.$disconnect();
  });

  describe("given two organizations that each bound the same hostname", () => {
    /** @scenario "Two organizations bind the same hostname to their own endpoints" */
    it("lists only the caller's own endpoints", async () => {
      const endpoints = await repository.findEndpoints({ organizationId: acme });

      expect(endpoints.map((endpoint) => endpoint.id)).toEqual([`pme-${acme}`]);
    });

    /** @scenario "Two organizations bind the same hostname to their own endpoints" */
    it("finds the hostname's binding in the caller's organization only", async () => {
      const found = await repository.findBindingByHostname({ organizationId: acme, hostname });
      const elsewhere = await repository.findBindingByHostname({
        organizationId: `org-none-${ns}`,
        hostname,
      });

      expect(found?.id).toBe(`pmb-${acme}`);
      expect(found?.organizationId).toBe(acme);
      expect(elsewhere).toBeNull();
    });
  });

  describe("given an organization binds a hostname it already bound", () => {
    it("is refused by the unique index, read as a taken hostname", async () => {
      const duplicate = await repository
        .createBinding(bindingOf(acme, "-again"))
        .catch((error: unknown) => error);

      expect(repository.isHostnameTaken(duplicate)).toBe(true);
      expect(await repository.findBindings({ organizationId: acme })).toHaveLength(1);
    });
  });
});
