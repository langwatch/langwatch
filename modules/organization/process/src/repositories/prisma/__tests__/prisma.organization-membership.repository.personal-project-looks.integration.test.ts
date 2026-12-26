/**
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 * Finding the looks into one personal project on Postgres: a look over many projects has no project
 * column, and somebody since removed from the organization still looked.
 */
import type { AuthzGrantsService } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const MINUTE = 60_000;

describe.skipIf(!DB_URL)("PrismaOrganizationMembershipRepository.getAuditLogs, of looks", () => {
  const namespace = `personal-project-looks-${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:personal-project-looks"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaOrganizationMembershipRepository.create({
    database: prisma,
    cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
    grants: createApiFixture<AuthzGrantsService>(),
  });
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  afterAll(async () => {
    try {
      await prisma.auditLog.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "PP60 The owner sees who looked inside" */
  it("finds a look at one project, one over many, and one by somebody no longer a member", async () => {
    const organization = await prisma.organization.create({
      data: { name: "Looks Org", slug: `--test-${namespace}` },
    });
    organizationIds.push(organization.id);
    // Vera has a user row and no membership: she was removed after she looked.
    const vera = await prisma.user.create({
      data: { email: `vera-${namespace}@test.com`, name: "Vera" },
    });
    userIds.push(vera.id);

    const [olives, adams] = [`olives-${namespace}`, `adams-${namespace}`];
    const [olive, adam] = [`olive-${namespace}`, `adam-${namespace}`];
    const looked = {
      organizationId: organization.id,
      userId: vera.id,
      action: "personal_project.view",
    };
    const now = Date.now();
    await prisma.auditLog.createMany({
      data: [
        {
          ...looked,
          id: `one-${namespace}`,
          createdAt: new Date(now - 3 * MINUTE),
          projectId: olives,
          metadata: { projectIds: [olives], ownerUserIds: [olive] },
        },
        {
          ...looked,
          id: `many-${namespace}`,
          createdAt: new Date(now - 2 * MINUTE),
          metadata: { projectIds: [adams, olives], ownerUserIds: [adam, olive] },
        },
        {
          ...looked,
          id: `team-${namespace}`,
          createdAt: new Date(now - MINUTE),
          metadata: { projectIds: [], teamIds: ["team-olive"], ownerUserIds: [olive] },
        },
        {
          ...looked,
          id: `adams-${namespace}`,
          createdAt: new Date(now),
          projectId: adams,
          metadata: { projectIds: [adams], ownerUserIds: [adam] },
        },
      ],
    });

    const { auditLogs } = await repository.getAuditLogs({
      organizationId: organization.id,
      action: "personal_project.view",
      lookedInto: { projectId: olives, ownerUserId: olive },
      startDate: now - 90 * 24 * 60 * MINUTE,
      pageOffset: 0,
      pageSize: 50,
    });

    expect(auditLogs.map(({ id }) => id)).toEqual(
      ["team", "many", "one"].map((name) => `${name}-${namespace}`),
    );
    expect(auditLogs.map(({ user }) => user?.name)).toEqual(["Vera", "Vera", "Vera"]);
  });
});
