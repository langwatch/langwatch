/**
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * The audit log filtered by one project, on memory and Postgres.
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
import { fromDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../memory/memory.organization.database.ts";
import type { OrganizationMembershipRepository } from "../../organization-membership.repository.ts";
import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `audit-project-filter-${nanoid(8)}`;
const id = (name: string) => `${name}-${namespace}`;
const VIEW = "personal_project.view";

/** Newest first, as the log lists them. */
const rows = [
  { name: "look-at-three", projectIds: ["olive", "omar", "ona"], action: VIEW },
  { name: "look-at-others", projectIds: ["omar", "ona"], action: VIEW },
  { name: "look-at-olive", projectId: "olive", projectIds: ["olive"], action: VIEW },
  { name: "olive-renamed", projectId: "olive", action: "project.update" },
  { name: "member-added", action: "organization.member.add" },
  { name: "not-a-look", projectIds: ["olive"], action: "organization.update" },
  { name: "elsewhere", org: "bravo", projectIds: ["olive"], action: VIEW },
].map(({ name, org = "acme", projectId, projectIds, action }, at) => ({
  id: id(name),
  createdAt: new Date(Date.UTC(2026, 11, 23, 9, 0, 60 - at)),
  organizationId: id(org),
  projectId: projectId ? id(projectId) : null,
  action,
  metadata: projectIds ? { because: "admin", projectIds: projectIds.map(id) } : undefined,
}));

function itFindsEveryLook(repositoryOf: () => OrganizationMembershipRepository): void {
  /** @scenario PP30d Filtering the audit log by a project finds every look that covered it */
  it("lists the project's own rows and each look that covered it, and no other row", async () => {
    const page = await repositoryOf().getAuditLogs({
      organizationId: id("acme"),
      projectId: id("olive"),
      pageOffset: 0,
      pageSize: 25,
    });

    expect(page.auditLogs.map((row) => row.id)).toEqual(
      ["look-at-three", "look-at-olive", "olive-renamed"].map(id),
    );
    expect(page.totalCount).toBe(3);
  });
}

describe("given the memory audit log filtered by one project", () => {
  const memory = MemoryOrganizationDatabase.create();
  memory.auditLogs.push(
    ...rows.map((row) => ({
      ...row,
      createdAt: fromDate(row.createdAt),
      userId: null,
      payload: null,
      ipAddress: null,
      userAgent: null,
      error: null,
      args: null,
      targetKind: null,
      targetId: null,
      before: null,
      after: null,
    })),
  );

  itFindsEveryLook(() => MemoryOrganizationMembershipRepository.create({ memory }));
});

describe.skipIf(!DB_URL)("given the Postgres audit log filtered by one project", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:audit-log-project-filter"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: id("acme"), name: "Acme", slug: `--test-${namespace}` },
    });
    await prisma.team.create({
      data: { id: id("team"), name: "Team", slug: id("team"), organizationId: id("acme") },
    });
    await prisma.project.create({
      data: {
        id: id("olive"),
        name: "Olive",
        slug: id("olive"),
        apiKey: id("key"),
        teamId: id("team"),
        language: "other",
        framework: "other",
      },
    });
    await prisma.auditLog.createMany({ data: rows });
  });

  afterAll(async () => {
    try {
      await prisma.auditLog.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
      await prisma.project.deleteMany({ where: { id: id("olive"), teamId: id("team") } });
      await prisma.team.deleteMany({ where: { id: id("team"), organizationId: id("acme") } });
      await prisma.organization.deleteMany({ where: { id: id("acme") } });
    } finally {
      await connection.closeOnce();
    }
  });

  itFindsEveryLook(() =>
    PrismaOrganizationMembershipRepository.create({
      database: prisma,
      cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
      grants: createApiFixture<AuthzGrantsService>(),
    }),
  );
});
