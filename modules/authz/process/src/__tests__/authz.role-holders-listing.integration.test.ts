/** @vitest-environment node */

/** Which API keys the organization's role holder listing names (role-holders-listing.feature). */
import { randomUUID } from "node:crypto";

import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EventingAuthzListingRepository } from "../repositories/eventing/eventing.authz-listing.repository.ts";
import { EventingAuthzReadRepository } from "../repositories/eventing/eventing.authz-read.repository.ts";
import { MemoryAuthzOrganizationPolicyRepository } from "../repositories/memory/memory.authz-organization-policy.repository.ts";
import { PrismaAuthzManagedGrantRepository } from "../repositories/prisma/prisma.authz-managed-grant.repository.ts";
import { AuthzService } from "../services/authz.service.ts";

const DB_URL = process.env.DATABASE_URL;

const uniqueSuffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

describe.skipIf(!DB_URL)(
  "given an organization whose project several API keys hold grants on",
  () => {
    const prisma = new PrismaClient({
      adapter: PrismaDriverAdapterService.create().create(DB_URL ?? "").adapter,
    });
    const authz = AuthzService.create({
      policies: MemoryAuthzOrganizationPolicyRepository.create(),
      repository: EventingAuthzReadRepository.create(prisma),
      listing: EventingAuthzListingRepository.create(prisma),
      bindings: PrismaAuthzManagedGrantRepository.create({ database: prisma }),
      isOnEngine: async () => true,
    });

    const testNamespace = `holders-${uniqueSuffix()}`;
    const keyIds = {
      admin: `key-${testNamespace}-admin`,
      langy: `key-${testNamespace}-langy`,
      revoked: `key-${testNamespace}-revoked`,
    };
    let organizationId: string;
    let userId: string;
    let projectId: string;

    const apiKeyRow = (input: {
      id: string;
      name: string;
      isSystemManaged?: boolean;
      revokedAt?: Date;
    }) => ({
      id: input.id,
      name: input.name,
      lookupId: `lookup-${input.id}`,
      hashedSecret: "not-a-real-secret",
      permissionMode: "restricted",
      userId,
      organizationId,
      isSystemManaged: input.isSystemManaged ?? false,
      revokedAt: input.revokedAt ?? null,
    });

    const keyGrant = (apiKeyId: string) => ({
      id: `grant-${apiKeyId}`,
      organizationId,
      principalType: "API_KEY" as const,
      principalId: apiKeyId,
      roleKey: "viewer",
      source: "grants-service",
      scopeType: "PROJECT" as const,
      scopeId: projectId,
      occurredAt: new Date(),
    });

    beforeAll(async () => {
      const user = await prisma.user.create({
        data: { name: "Ana Ruiz", email: `ana-${testNamespace}@example.com` },
      });
      userId = user.id;
      const organization = await prisma.organization.create({
        data: { name: `ACME ${testNamespace}`, slug: `--test-org-${testNamespace}` },
      });
      organizationId = organization.id;
      await prisma.organizationUser.create({ data: { userId, organizationId, role: "ADMIN" } });
      const team = await prisma.team.create({
        data: { name: "Support", slug: `--test-team-${testNamespace}`, organizationId },
      });
      const project = await prisma.project.create({
        data: {
          name: "support-agent",
          slug: `--test-proj-${testNamespace}`,
          apiKey: `sk-lw-test-${uniqueSuffix()}`,
          teamId: team.id,
          language: "en",
          framework: "test",
        },
      });
      projectId = project.id;

      await prisma.apiKey.createMany({
        data: [
          apiKeyRow({ id: keyIds.admin, name: "CI ingestion" }),
          apiKeyRow({ id: keyIds.langy, name: "Langy session", isSystemManaged: true }),
          apiKeyRow({ id: keyIds.revoked, name: "Old CI key", revokedAt: new Date() }),
        ],
      });
      await prisma.grant.createMany({
        data: [keyGrant(keyIds.admin), keyGrant(keyIds.langy), keyGrant(keyIds.revoked)],
      });
    });

    afterAll(async () => {
      if (!organizationId) return;
      await cleanupTestRows(prisma, [
        ["grant", { organizationId }],
        ["apiKey", { organizationId }],
        ["project", { team: { organizationId } }],
        ["organizationUser", { organizationId }],
        ["team", { organizationId }],
        ["organization", { id: organizationId }],
        ["user", { id: userId }],
      ]);
      await prisma.$disconnect();
    });

    describe("when the organization's role holders are listed", () => {
      /** @scenario A Langy session key is not listed as a role holder */
      it("names the key an administrator made and leaves the Langy session key out", async () => {
        const holders = await authz.listManagedBindingsForOrganization({ organizationId });
        const keys = holders.flatMap((binding) => (binding.apiKeyId ? [binding.apiKeyId] : []));

        expect(keys).toContain(keyIds.admin);
        expect(keys).not.toContain(keyIds.langy);
      });

      /** @scenario A revoked key's leftover grant is not listed as a role holder */
      it("leaves a revoked key out even while its grant row is still stored", async () => {
        const holders = await authz.listManagedBindingsForOrganization({ organizationId });

        expect(holders.map((binding) => binding.apiKeyId)).not.toContain(keyIds.revoked);
      });
    });
  },
);
