import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  projectKindsHiddenFrom,
  type PaginatedProjects,
  type Project,
  type ProjectApi,
} from "@langwatch/project-contract";

import type { ApiKeyLineageService } from "./api-key-lineage.service.ts";

/** The page a listing asks for, and the key (and its owner's role) whose reach cuts it. */
export type VisibleProjectsQuery = Readonly<{
  apiKeyId: string;
  userId: string | null;
  organizationId: string;
  page: number;
  limit: number;
}>;

/** What a provisioning request names: the project, and the team it goes into or creates. */
export type ProjectProvisioningRequest = Readonly<{
  organizationId: string;
  userId: string | null;
  /** The key the request came in on, which the project's service key descends from (ADR-210). */
  callerApiKeyId: string;
  teamId?: string | undefined;
  newTeamName?: string | undefined;
  name: string;
  language: string;
  framework: string;
}>;

/** A provisioned project, with the service key minted beside it. */
export type ProvisionedProject = Readonly<{
  project: Project;
  serviceKey: Readonly<{ token: string; apiKeyId: string }>;
}>;

/**
 * The `/api/projects` collection behind an organization key: a listing cut to
 * what the presented key reaches, and a project provisioned with an ADMIN
 * service key on it alone, belonging to no member.
 */
export class ProjectProvisioningService {
  static create(options: {
    apiKeys: Pick<ApiKeyApi, "create" | "resolveVisibleProjects">;
    organizations: Pick<OrganizationApi, "isMember" | "getMember">;
    projects: Pick<ProjectApi, "createInOrganization" | "listByOrganization">;
    lineages: Pick<ApiKeyLineageService, "refuseInSuspendedOrganization">;
  }): ProjectProvisioningService {
    return new ProjectProvisioningService(options);
  }

  private constructor(
    private readonly options: {
      apiKeys: Pick<ApiKeyApi, "create" | "resolveVisibleProjects">;
      organizations: Pick<OrganizationApi, "isMember" | "getMember">;
      projects: Pick<ProjectApi, "createInOrganization" | "listByOrganization">;
      lineages: Pick<ApiKeyLineageService, "refuseInSuspendedOrganization">;
    },
  ) {}

  async listVisibleProjects(input: VisibleProjectsQuery): Promise<PaginatedProjects> {
    const visible = await this.options.apiKeys.resolveVisibleProjects({
      apiKeyId: input.apiKeyId,
      organizationId: input.organizationId,
    });

    return this.options.projects.listByOrganization({
      organizationId: input.organizationId,
      page: input.page,
      limit: input.limit,
      hiddenKinds: projectKindsHiddenFrom(await this.#ownerRole(input)),
      ...(visible.kind === "some" ? { projectIds: visible.ids } : {}),
      // A person's key lists their own personal workspace, never another member's.
      ...(input.userId ? { personalWorkspacesOf: input.userId } : {}),
    });
  }

  /** The key owner's organisation role; a service key acts for nobody, so it has none. */
  async #ownerRole(input: VisibleProjectsQuery): Promise<string | null> {
    const { organizationId, userId } = input;
    if (!userId || !(await this.options.organizations.isMember({ organizationId, userId }))) {
      return null;
    }
    return (await this.options.organizations.getMember({ organizationId, userId })).role;
  }

  /** The key's create asks the same standing again; asking first leaves no project behind it. */
  async provisionProject({
    callerApiKeyId,
    ...input
  }: ProjectProvisioningRequest): Promise<ProvisionedProject> {
    await this.options.lineages.refuseInSuspendedOrganization({
      organizationId: input.organizationId,
    });
    const project = await this.options.projects.createInOrganization(input);
    const created = await this.options.apiKeys.create({
      name: `${project.name} Service Key`,
      userId: null,
      createdByUserId: input.userId,
      requestingApiKeyId: callerApiKeyId,
      organizationId: input.organizationId,
      permissionMode: "all",
      bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: project.id }],
    });

    return { project, serviceKey: { token: created.token, apiKeyId: created.apiKey.id } };
  }
}
