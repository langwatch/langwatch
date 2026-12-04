/**
 * The real project module over its memory repositories, for a peer's suite that reads projects
 * through `ProjectApi`. Its own peers are fixtures that throw by name: a read never reaches them.
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { ProjectModule } from "../../app/project.app.ts";
import { MemoryProjectStorageSettingsRepository } from "../../repositories/memory/memory.project-storage-settings.repository.ts";
import { MemoryProjectDatabase } from "../../repositories/memory/memory.project.database.ts";
import { MemoryProjectRepository } from "../../repositories/memory/memory.project.repository.ts";

/** A project to seed: its organisation gets one team, and `archived` sets it archived. */
export interface SeededProject {
  readonly id: string;
  readonly organizationId: string;
  readonly lwqlKey: string;
  readonly archived?: boolean;
}

const SEEDED_AT = new Date("2026-09-01T00:00:00.000Z");

/** `ProjectApi` as the project module answers it, and a way to archive a project meanwhile. */
export async function projectOverMemory({
  projects,
}: {
  projects: readonly SeededProject[];
}): Promise<{ projects: ProjectApi; archive: (projectId: string) => void }> {
  const memory = MemoryProjectDatabase.create();
  const repository = MemoryProjectRepository.create({ memory });
  for (const organizationId of new Set(projects.map((project) => project.organizationId))) {
    memory.putTeam({
      id: `team-${organizationId}`,
      name: organizationId,
      slug: organizationId,
      organizationId,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    });
  }
  for (const { id, organizationId, lwqlKey, archived = false } of projects) {
    const created = await repository.create({
      id,
      name: id,
      slug: id,
      apiKey: `sk-lw-${id}`,
      teamId: `team-${organizationId}`,
      language: "python",
      framework: "openai",
    });
    memory.putProject({ ...created, lwqlKey, archivedAt: archived ? SEEDED_AT : null });
  }

  const module = ProjectModule.create({
    dependencies: {
      authorization: createApiFixture<AuthzApi>({}, "authorization"),
      organizations: createApiFixture<OrganizationApi>({}, "organizations"),
      auditLog: createApiFixture<AuditLogApi>({}, "auditLog"),
      dataPrivacy: createApiFixture<DataPrivacyApi>({}, "dataPrivacy"),
    },
    repositories: {
      projects: repository,
      storageSettings: MemoryProjectStorageSettingsRepository.create({ memory }),
    },
    config: undefined,
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });

  const archive = (projectId: string): void => {
    const project = memory.findProject(projectId);
    if (project === undefined) throw new Error(`no seeded project ${projectId}`);
    memory.putProject({ ...project, archivedAt: SEEDED_AT });
  };
  return { projects: module, archive };
}
