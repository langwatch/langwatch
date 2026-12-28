import type { AuditLogApi } from "@langwatch/audit-log-contract";
import {
  ADMIN_WORKSPACE_VIEW_ACTION,
  ADMIN_WORKSPACE_VIEW_DEDUP_MS,
} from "@langwatch/enterprise-governance-contract";
import { type OrganizationApi, TeamNotFoundError } from "@langwatch/organization-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { PROJECT_KIND, type ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/governance/admin-trace-access.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createGovernanceTestConnection } from "../app/__tests__/governance-database.fixture.ts";
import type { GovernanceOcsfEventWriter } from "../repositories/governance.repositories.ts";
import { DefaultGovernanceAdminWorkspaceViewAuditService } from "../services/admin-workspace-view-audit.service.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl ? createGovernanceTestConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const suffix = nanoid(8);
const ORG_ID = `org-awva-${suffix}`;
const GOV_PROJECT_ID = `proj-awva-gov-${suffix}`;
const ADMIN_ID = `usr-awva-admin-${suffix}`;
const VICTIM_ID = `usr-awva-victim-${suffix}`;
const TEAM_MEMBER_ID = `usr-awva-tm-${suffix}`;
const PERSONAL_TEAM_ID = `team-awva-personal-${suffix}`;
const SHARED_TEAM_ID = `team-awva-shared-${suffix}`;

/** The mirror the service writes best-effort, as a spy. */
type MirrorInput = Parameters<GovernanceOcsfEventWriter["insertEvent"]>[0];
const mirror = vi.fn(async (_input: MirrorInput): Promise<void> => undefined);
class SpyOcsf implements GovernanceOcsfEventWriter {
  insertEvent(input: MirrorInput): Promise<void> {
    return mirror(input);
  }
}

const projects = createApiFixture<ProjectApi>({
  ensureInternal: async () => ({
    id: GOV_PROJECT_ID,
    name: "Governance",
    slug: "governance",
    teamId: PERSONAL_TEAM_ID,
    kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
    archivedAtMs: null,
    traceSharingEnabled: false,
  }),
});

/** Audit-log's write and dedup, answered over the same table this suite asserts on. */
const auditLog = createApiFixture<AuditLogApi>({
  record: async ({ metadata, before, after, args: _args, ...entry }) => {
    const row = await prisma.auditLog.create({
      data: {
        ...entry,
        metadata: metadata ?? undefined,
        before: before ?? undefined,
        after: after ?? undefined,
      },
      select: { id: true, createdAt: true },
    });
    return { id: row.id, occurredAt: row.createdAt.getTime() };
  },
  hasRecordedSince: async ({ sinceMs, ...where }) =>
    (await prisma.auditLog.findFirst({
      where: { ...where, createdAt: { gte: new Date(sinceMs) } },
      select: { id: true },
    })) !== null,
});

/** Organization's team reads, answered from the rows this suite seeds. */
const teams = createApiFixture<OrganizationApi>({
  getTeam: async ({ organizationId, teamId }) => {
    const team = await prisma.team.findFirst({ where: { id: teamId, organizationId } });
    if (!team) throw new TeamNotFoundError(teamId);
    return team;
  },
  getTeamWithMembers: async ({ organizationId, slug }) => {
    const team = await prisma.team.findFirstOrThrow({
      where: { slug, organizationId },
      include: { members: true },
    });
    return {
      ...team,
      members: team.members.map((member) => ({
        userId: member.userId,
        teamId: member.teamId,
        role: "MEMBER" as const,
        assignedRoleId: null,
        assignedRole: null,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
        user: { id: member.userId, name: null, email: null, image: null },
      })),
    };
  },
});

describe.skipIf(!databaseUrl)("AdminWorkspaceViewAuditService", () => {
  const service = ({ clock }: { clock?: () => number } = {}) =>
    DefaultGovernanceAdminWorkspaceViewAuditService.create({
      clock,
      auditLog,
      teams,
      targets: projects,
      projects,
      events: new SpyOcsf(),
    });

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: ORG_ID, name: `AWVA ${suffix}`, slug: `awva-${suffix}` },
    });
    await prisma.user.createMany({
      data: [
        { id: ADMIN_ID, email: `awva-admin-${suffix}@example.com`, name: "Admin" },
        { id: VICTIM_ID, email: `awva-victim-${suffix}@example.com`, name: "Victim" },
        { id: TEAM_MEMBER_ID, email: `awva-tm-${suffix}@example.com`, name: "TeamMember" },
      ],
    });
    await prisma.organizationUser.createMany({
      data: [
        { organizationId: ORG_ID, userId: ADMIN_ID, role: "ADMIN" },
        { organizationId: ORG_ID, userId: VICTIM_ID, role: "MEMBER" },
        { organizationId: ORG_ID, userId: TEAM_MEMBER_ID, role: "MEMBER" },
      ],
    });
    // Victim's personal team — an admin drilling here is the canonical
    // privileged read.
    await prisma.team.create({
      data: {
        id: PERSONAL_TEAM_ID,
        name: `Victim's Personal ${suffix}`,
        slug: `awva-personal-${suffix}`,
        organizationId: ORG_ID,
        isPersonal: true,
        ownerUserId: VICTIM_ID,
      },
    });
    // Shared team with TEAM_MEMBER as a member and the admin outside it: a
    // drill-in from the admin records, one from the member does not.
    await prisma.team.create({
      data: {
        id: SHARED_TEAM_ID,
        name: `Shared ${suffix}`,
        slug: `awva-shared-${suffix}`,
        organizationId: ORG_ID,
        isPersonal: false,
      },
    });
    await prisma.teamUser.create({
      data: { userId: TEAM_MEMBER_ID, teamId: SHARED_TEAM_ID, role: "MEMBER" },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.auditLog
      .deleteMany({
        where: {
          OR: [
            { userId: { in: [ADMIN_ID, VICTIM_ID, TEAM_MEMBER_ID] } },
            { organizationId: ORG_ID },
          ],
        },
      })
      .catch(() => undefined);
    await prisma.teamUser
      .deleteMany({ where: { teamId: { in: [PERSONAL_TEAM_ID, SHARED_TEAM_ID] } } })
      .catch(() => undefined);
    await prisma.team
      .deleteMany({ where: { id: { in: [PERSONAL_TEAM_ID, SHARED_TEAM_ID] } } })
      .catch(() => undefined);
    await prisma.organizationUser
      .deleteMany({ where: { organizationId: ORG_ID } })
      .catch(() => undefined);
    await prisma.user
      .deleteMany({ where: { id: { in: [ADMIN_ID, VICTIM_ID, TEAM_MEMBER_ID] } } })
      .catch(() => undefined);
    await prisma.organization.deleteMany({ where: { id: ORG_ID } }).catch(() => undefined);
  }, 60_000);

  describe("when an admin drills into another user's workspace", () => {
    it("records an audit row for another user's personal workspace", async () => {
      const result = await service().recordView({
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetTeamId: PERSONAL_TEAM_ID,
        kind: "personal",
      });
      expect(result.recorded).toBe(true);
      expect(result.auditLogId).toBeTruthy();

      const row = await prisma.auditLog.findUniqueOrThrow({
        where: { id: result.auditLogId! },
      });
      expect(row.userId).toBe(ADMIN_ID);
      expect(row.organizationId).toBe(ORG_ID);
      expect(row.action).toBe(ADMIN_WORKSPACE_VIEW_ACTION);
      expect(row.targetKind).toBe("personal_workspace");
      expect(row.targetId).toBe(PERSONAL_TEAM_ID);
      expect(row.metadata).toEqual({
        kind: "personal",
        workspaceLabel: `Victim's Personal ${suffix}`,
      });
    });

    /** @scenario "Audit emission is idempotent within a 5-min window per (admin, target, kind)" */
    it("dedups within the 5-minute window, answering recorded=false the second time", async () => {
      const first = await prisma.auditLog.count({
        where: {
          userId: ADMIN_ID,
          action: ADMIN_WORKSPACE_VIEW_ACTION,
          targetId: PERSONAL_TEAM_ID,
        },
      });
      const result = await service().recordView({
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetTeamId: PERSONAL_TEAM_ID,
        kind: "personal",
      });
      expect(result.recorded).toBe(false);
      expect(result.auditLogId).toBeNull();
      const after = await prisma.auditLog.count({
        where: {
          userId: ADMIN_ID,
          action: ADMIN_WORKSPACE_VIEW_ACTION,
          targetId: PERSONAL_TEAM_ID,
        },
      });
      expect(after).toBe(first);
    });

    /** @scenario "Audit emission is idempotent within a 5-min window per (admin, target, kind)" */
    it("writes a second row once the 5 minutes have passed", async () => {
      const view = {
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetTeamId: PERSONAL_TEAM_ID,
        kind: "personal",
      } as const;
      const rows = () =>
        prisma.auditLog.findMany({
          where: {
            userId: ADMIN_ID,
            action: ADMIN_WORKSPACE_VIEW_ACTION,
            targetId: PERSONAL_TEAM_ID,
          },
          orderBy: { createdAt: "desc" },
        });
      await service().recordView(view);
      const before = await rows();
      const lastRowAt = before[0]!.createdAt.getTime();

      const atTheEdge = await service({
        clock: () => lastRowAt + ADMIN_WORKSPACE_VIEW_DEDUP_MS,
      }).recordView(view);
      expect(atTheEdge.recorded).toBe(false);

      const later = await service({
        clock: () => lastRowAt + ADMIN_WORKSPACE_VIEW_DEDUP_MS + 1,
      }).recordView(view);
      expect(later.recorded).toBe(true);
      await expect(rows()).resolves.toHaveLength(before.length + 1);
    });

    it("records a team workspace the admin is not a member of", async () => {
      const result = await service().recordView({
        actorUserId: ADMIN_ID,
        organizationId: ORG_ID,
        targetTeamId: SHARED_TEAM_ID,
        kind: "team",
      });
      expect(result.recorded).toBe(true);

      const row = await prisma.auditLog.findUniqueOrThrow({
        where: { id: result.auditLogId! },
      });
      expect(row.targetKind).toBe("team_workspace");
      expect(row.metadata).toEqual({ kind: "team", workspaceLabel: `Shared ${suffix}` });
    });
  });

  describe("when the viewer is looking at their own workspace", () => {
    /** @scenario "Self-view short-circuit — no audit row for own-workspace or team-member view" */
    it("short-circuits a view of one's own personal workspace without writing a row", async () => {
      const before = await prisma.auditLog.count({
        where: { userId: VICTIM_ID, action: ADMIN_WORKSPACE_VIEW_ACTION },
      });
      const result = await service().recordView({
        actorUserId: VICTIM_ID,
        organizationId: ORG_ID,
        targetTeamId: PERSONAL_TEAM_ID,
        kind: "personal",
      });
      expect(result.recorded).toBe(false);
      expect(result.auditLogId).toBeNull();
      const after = await prisma.auditLog.count({
        where: { userId: VICTIM_ID, action: ADMIN_WORKSPACE_VIEW_ACTION },
      });
      expect(after).toBe(before);
    });

    it("short-circuits a team member's view of their own team", async () => {
      const before = await prisma.auditLog.count({
        where: { userId: TEAM_MEMBER_ID, action: ADMIN_WORKSPACE_VIEW_ACTION },
      });
      const result = await service().recordView({
        actorUserId: TEAM_MEMBER_ID,
        organizationId: ORG_ID,
        targetTeamId: SHARED_TEAM_ID,
        kind: "team",
      });
      expect(result.recorded).toBe(false);
      const after = await prisma.auditLog.count({
        where: { userId: TEAM_MEMBER_ID, action: ADMIN_WORKSPACE_VIEW_ACTION },
      });
      expect(after).toBe(before);
    });
  });

  describe("when the target belongs to another organization", () => {
    it("answers the not-found shape, so nothing is enumerable", async () => {
      // The service must not confirm the team exists by writing a row, and
      // must not answer differently than the never-existed path.
      const foreignOrgId = `org-awva-foreign-${suffix}`;
      const foreignTeamId = `team-awva-foreign-${suffix}`;
      await prisma.organization.create({
        data: { id: foreignOrgId, name: `Foreign ${suffix}`, slug: `awva-foreign-${suffix}` },
      });
      await prisma.team.create({
        data: {
          id: foreignTeamId,
          name: `Foreign team ${suffix}`,
          slug: `awva-foreign-team-${suffix}`,
          organizationId: foreignOrgId,
          isPersonal: false,
        },
      });

      try {
        const result = await service().recordView({
          actorUserId: ADMIN_ID,
          organizationId: ORG_ID,
          targetTeamId: foreignTeamId,
          kind: "team",
        });
        expect(result.recorded).toBe(false);
        expect(result.auditLogId).toBeNull();

        const phantom = await service().recordView({
          actorUserId: ADMIN_ID,
          organizationId: ORG_ID,
          targetTeamId: `team-phantom-${suffix}`,
          kind: "team",
        });
        expect(phantom.recorded).toBe(false);
        expect(phantom.auditLogId).toBeNull();
      } finally {
        await prisma.team.deleteMany({ where: { id: foreignTeamId } }).catch(() => undefined);
        await prisma.organization
          .deleteMany({ where: { id: foreignOrgId } })
          .catch(() => undefined);
      }
    });
  });

  describe("when the OCSF mirror is wired", () => {
    async function withFreshTarget(
      label: string,
      body: (teamId: string) => Promise<void>,
    ): Promise<void> {
      const teamId = `team-awva-${label}-${suffix}`;
      const userId = `usr-awva-${label}-${suffix}`;
      await prisma.user.create({
        data: { id: userId, email: `awva-${label}-${suffix}@example.com`, name: label },
      });
      await prisma.organizationUser.create({
        data: { organizationId: ORG_ID, userId, role: "MEMBER" },
      });
      await prisma.team.create({
        data: {
          id: teamId,
          name: `${label} personal ${suffix}`,
          slug: `awva-${label}-${suffix}`,
          organizationId: ORG_ID,
          isPersonal: true,
          ownerUserId: userId,
        },
      });
      try {
        await body(teamId);
      } finally {
        await prisma.team.deleteMany({ where: { id: teamId } });
        await prisma.organizationUser.deleteMany({ where: { userId, organizationId: ORG_ID } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    }

    it("emits the mirror keyed by the audit-log id", async () => {
      mirror.mockClear();
      await withFreshTarget("fresh", async (teamId) => {
        const result = await service().recordView({
          actorUserId: ADMIN_ID,
          organizationId: ORG_ID,
          targetTeamId: teamId,
          kind: "personal",
        });
        expect(result.recorded).toBe(true);
        expect(mirror).toHaveBeenCalledTimes(1);
        expect(mirror.mock.calls[0]![0]).toMatchObject({
          tenantId: GOV_PROJECT_ID,
          eventId: result.auditLogId,
          actorUserId: ADMIN_ID,
          sourceId: teamId,
          sourceType: "personal_workspace",
        });
      });
    });

    it("writes the audit row even when the mirror fails", async () => {
      mirror.mockClear();
      mirror.mockRejectedValueOnce(new Error("clickhouse explode"));
      await withFreshTarget("ocsf-fail", async (teamId) => {
        const result = await service().recordView({
          actorUserId: ADMIN_ID,
          organizationId: ORG_ID,
          targetTeamId: teamId,
          kind: "personal",
        });
        // The SOC2 contract: the AuditLog row is written even though the
        // mirror failed.
        expect(result.recorded).toBe(true);
        expect(result.auditLogId).toBeTruthy();
        const row = await prisma.auditLog.findUnique({ where: { id: result.auditLogId! } });
        expect(row).not.toBeNull();
      });
    });
  });
});
