/**
 * The organization fence on the audit trail.
 */

import type { AuthzGrantsService } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PrismaOrganizationMembershipRepository } from "../prisma/prisma.organization-membership.repository.ts";

const organizationUserFindMany = vi.fn();
const projectFindMany = vi.fn();
const auditLogFindMany = vi.fn();
const auditLogCount = vi.fn();
const userFindMany = vi.fn();

const prisma = prismaDouble({
  organizationUser: { findMany: organizationUserFindMany },
  project: { findMany: projectFindMany },
  auditLog: { findMany: auditLogFindMany, count: auditLogCount },
  user: { findMany: userFindMany },
});

const writer = createApiFixture<AuthzGrantsService>();

let repository: PrismaOrganizationMembershipRepository;

beforeEach(() => {
  vi.clearAllMocks();
  organizationUserFindMany.mockResolvedValue([{ userId: "user_shared" }]);
  projectFindMany.mockResolvedValue([{ id: "project_acme" }]);
  auditLogFindMany.mockResolvedValue([]);
  auditLogCount.mockResolvedValue(0);
  userFindMany.mockResolvedValue([]);
  repository = PrismaOrganizationMembershipRepository.create({
    database: prisma,
    grants: writer,
    cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
  });
});

/** Every predicate the built query carries, flattened out of its AND / OR tree. */
function predicatesOf(where: unknown): unknown[] {
  if (!where || typeof where !== "object") return [];
  const node = where as Record<string, unknown>;
  const children = [
    ...((node.AND as unknown[] | undefined) ?? []),
    ...((node.OR as unknown[] | undefined) ?? []),
  ];
  return [node, ...children.flatMap((child) => predicatesOf(child))];
}

describe("given an organization's audit trail", () => {
  describe("when a member of it also belongs to another organization", () => {
    /** @scenario "Project rows are fenced to the organization's own projects" */
    it("matches project rows against this organization's projects, never against any project at all", async () => {
      await repository.getAuditLogs({
        organizationId: "org_acme",
        pageOffset: 0,
        pageSize: 25,
      });

      expect(projectFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { team: { organizationId: "org_acme" } } }),
      );
      const where = auditLogFindMany.mock.calls[0]![0].where;
      const predicates = predicatesOf(where);
      expect(predicates).toContainEqual(
        expect.objectContaining({
          organizationId: null,
          projectId: { in: ["project_acme"] },
        }),
      );
      expect(predicates).not.toContainEqual(expect.objectContaining({ projectId: { not: null } }));
    });
  });

  describe("when the filter names a project of another organization", () => {
    /** @scenario "A project filter naming another organization's project returns nothing" */
    it("returns nothing and never reads the audit table", async () => {
      await expect(
        repository.getAuditLogs({
          organizationId: "org_acme",
          projectId: "project_bravo",
          pageOffset: 0,
          pageSize: 25,
        }),
      ).resolves.toEqual({ auditLogs: [], totalCount: 0 });

      expect(auditLogFindMany).not.toHaveBeenCalled();
      expect(auditLogCount).not.toHaveBeenCalled();
    });
  });

  describe("when the filter names one of its own projects", () => {
    /** @scenario "A project-filtered read holds only that project's events" */
    /** @scenario PP30d Filtering the audit log by a project finds every look that covered it */
    it("matches that project's rows and the looks that covered it, never an organization-wide row", async () => {
      await repository.getAuditLogs({
        organizationId: "org_acme",
        projectId: "project_acme",
        pageOffset: 0,
        pageSize: 25,
      });

      const predicates = predicatesOf(auditLogFindMany.mock.calls[0]![0].where);
      expect(predicates).toContainEqual({
        OR: [
          { projectId: "project_acme" },
          {
            organizationId: "org_acme",
            action: "personal_project.view",
            metadata: { path: ["projectIds"], array_contains: ["project_acme"] },
          },
        ],
      });
      expect(predicates).not.toContainEqual(expect.objectContaining({ projectId: null }));
      expect(auditLogCount.mock.calls[0]![0].where).toEqual(
        auditLogFindMany.mock.calls[0]![0].where,
      );
    });
  });
});

describe("given the audit rows of personal projects", () => {
  const stored = {
    createdAt: new Date("2026-12-23T09:00:00.000Z"),
    userId: "user_ada",
    projectId: null,
    organizationId: "org_acme",
    targetId: null,
    metadata: null,
  };

  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("asks for the receiver's and the projects' names, and answers them", async () => {
    userFindMany.mockResolvedValue([{ id: "user_vera", name: "Vera", email: "vera@acme.test" }]);
    projectFindMany.mockResolvedValue([{ id: "project_olive", name: "Olive" }]);
    auditLogFindMany.mockResolvedValue([
      { ...stored, id: "a1", action: "personal_project.right_given", targetId: "user_vera" },
      {
        ...stored,
        id: "a2",
        action: "personal_project.view",
        metadata: { projectIds: ["project_gone", "project_olive"] },
      },
    ]);
    auditLogCount.mockResolvedValue(2);

    const { auditLogs } = await repository.getAuditLogs({
      organizationId: "org_acme",
      pageOffset: 0,
      pageSize: 25,
    });

    expect(userFindMany.mock.calls[0]![0].where).toEqual({
      id: { in: ["user_ada", "user_vera"] },
    });
    expect(projectFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["project_gone", "project_olive"] },
          team: { organizationId: "org_acme" },
        },
      }),
    );
    expect(auditLogs[0]).toMatchObject({ targetName: "Vera" });
    expect(auditLogs[0]).not.toHaveProperty("projects");
    expect(auditLogs[1]).toMatchObject({
      targetName: null,
      projects: [
        { id: "project_gone", name: null },
        { id: "project_olive", name: "Olive" },
      ],
    });
  });
});

describe("given an audit row written under an impersonation", () => {
  const stored = {
    id: "audit_1",
    createdAt: new Date("2026-10-10T09:00:00.000Z"),
    userId: "user_alice",
    projectId: null,
    organizationId: "org_acme",
    action: "organization.member.add",
    args: null,
    error: null,
    ipAddress: "198.51.100.12",
    userAgent: null,
    targetKind: null,
    targetId: null,
    before: null,
    after: null,
  };

  beforeEach(() => {
    userFindMany.mockResolvedValue([
      { id: "user_alice", name: "Alice", email: "alice@acme.test" },
      { id: "user_operator", name: "Operator", email: "op@langwatch.test" },
    ]);
  });

  /** @scenario An impersonated entry names the operator as well as the person */
  it.each([
    ["the stored column", { actorUserId: "user_operator", metadata: null }],
    [
      "the tRPC door's metadata",
      { actorUserId: null, metadata: { impersonatorId: "user_operator" } },
    ],
  ])("names the operator read from %s", async (_source, impersonation) => {
    auditLogFindMany.mockResolvedValue([{ ...stored, ...impersonation }]);
    auditLogCount.mockResolvedValue(1);

    const { auditLogs } = await repository.getAuditLogs({
      organizationId: "org_acme",
      pageOffset: 0,
      pageSize: 25,
    });

    expect(auditLogs[0]).toMatchObject({
      actorUserId: "user_operator",
      actorUser: { id: "user_operator", name: "Operator", email: "op@langwatch.test" },
      user: { id: "user_alice" },
    });
  });
});
