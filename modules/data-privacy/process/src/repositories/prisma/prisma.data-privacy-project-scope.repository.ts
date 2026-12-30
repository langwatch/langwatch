import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  DataPrivacyProjectScope,
  DataPrivacyProjectScopeRepository,
} from "../data-privacy-project-scope.repository.ts";

/** Only the shared delegate this reader touches; it claims no table (R40). */
type DataPrivacyProjectScopeDatabase = Pick<PrismaClient, "project" | "organizationUser">;

/** Project's row, its team's organisation and a personal owner's membership, through shares. */
export class PrismaDataPrivacyProjectScopeRepository implements DataPrivacyProjectScopeRepository {
  static create(prisma: DataPrivacyProjectScopeDatabase): PrismaDataPrivacyProjectScopeRepository {
    return new PrismaDataPrivacyProjectScopeRepository(prisma);
  }

  private constructor(private readonly prisma: DataPrivacyProjectScopeDatabase) {}

  async find({ projectId }: { projectId: string }): Promise<DataPrivacyProjectScope | null> {
    return (await this.findMany({ projectIds: [projectId] }))[0] ?? null;
  }

  async findMany({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<DataPrivacyProjectScope[]> {
    if (projectIds.length === 0) return [];
    const projects = await this.prisma.project.findMany({
      where: { id: { in: [...projectIds] } },
      select: {
        id: true,
        teamId: true,
        isPersonal: true,
        departmentId: true,
        ownerUserId: true,
        team: { select: { organizationId: true } },
      },
    });
    const owners = projects.flatMap((project) =>
      project.isPersonal && project.ownerUserId && project.team
        ? [{ userId: project.ownerUserId, organizationId: project.team.organizationId }]
        : [],
    );
    const memberships =
      owners.length === 0
        ? []
        : await this.prisma.organizationUser.findMany({
            where: { OR: owners },
            select: { userId: true, organizationId: true, departmentId: true },
          });
    const ownerDepartment = new Map(
      memberships.map((row) => [`${row.organizationId}:${row.userId}`, row.departmentId]),
    );

    return projects.flatMap((project) => {
      if (!project.team) return [];
      const organizationId = project.team.organizationId;
      const departmentId = project.isPersonal
        ? (ownerDepartment.get(`${organizationId}:${project.ownerUserId}`) ?? null)
        : project.departmentId;
      return [
        {
          projectId: project.id,
          organizationId,
          teamId: project.teamId,
          isPersonal: project.isPersonal,
          departmentId,
        },
      ];
    });
  }
}
