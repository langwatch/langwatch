import type { AuthzApi } from "@langwatch/authz-contract";
import type { AggregateRule, ProjectPersonalPrivacy } from "@langwatch/project-contract";

import type { ProjectRepository } from "../repositories/project.repository.ts";

type PersonalProjectPrivacyDependencies = Readonly<{
  projects: Pick<
    ProjectRepository,
    "findAggregate" | "findPersonalProjectIds" | "findReadableProjectIds"
  > & {
    findLiveBySlugInOrganization(input: {
      slug: string;
      organizationId: string;
    }): Promise<readonly Readonly<{ id: string }>[]>;
  };
  authorization: Pick<
    AuthzApi,
    "findClosedPersonalProjects" | "findPersonalProjectSwitches" | "getDecision" | "hasPermission"
  >;
}>;

/** One reader's question about one project of an organisation. */
type AskedProject = Readonly<{
  organizationId: string;
  projectId: string;
  by: Readonly<{ id: string }>;
}>;

/**
 * What the screens may say about personal projects (ADR-272). Authz decides; this only asks it,
 * and through reads that count as no look.
 */
export class PersonalProjectPrivacyService {
  static create(deps: PersonalProjectPrivacyDependencies): PersonalProjectPrivacyService {
    return new PersonalProjectPrivacyService(deps);
  }

  private constructor(private readonly deps: PersonalProjectPrivacyDependencies) {}

  /**
   * A project the organisation does not hold is answered as one that is not closed, and so is a
   * closed one to a reader who could not know of it.
   */
  async describe({
    organizationId,
    projectId,
    projectSlug,
    by,
  }: {
    organizationId: string;
    projectId?: string | undefined;
    projectSlug?: string | undefined;
    by: Readonly<{ id: string }>;
  }): Promise<ProjectPersonalPrivacy> {
    const { isOpen } = await this.deps.authorization.findPersonalProjectSwitches({
      organizationId,
    });
    const said = { areAdminsClosedOut: !isOpen };
    if (isOpen) return { ...said, isClosed: false };

    const askedId = projectId ?? (await this.findIdAt({ organizationId, projectSlug }));
    const closedId =
      askedId && (await this.findClosedId({ organizationId, projectId: askedId, by }));
    if (!closedId) return { ...said, isClosed: false };

    const isTold =
      (await this.wouldBeLetIn({ projectId: closedId, by })) ||
      (projectId !== undefined && (await this.seesGovernance({ organizationId, by })));
    return { ...said, isClosed: isTold };
  }

  private async findIdAt({
    organizationId,
    projectSlug,
  }: {
    organizationId: string;
    projectSlug: string | undefined;
  }): Promise<string | undefined> {
    if (projectSlug === undefined) return undefined;
    const [project] = await this.deps.projects.findLiveBySlugInOrganization({
      organizationId,
      slug: projectSlug,
    });
    return project?.id;
  }

  /** Whether being closed is all that keeps the reader out. Asked of a closed project only, so it
   *  is always refused, and a refusal is no look. */
  private async wouldBeLetIn({
    projectId,
    by,
  }: Pick<AskedProject, "projectId" | "by">): Promise<boolean> {
    const { denialReason } = await this.deps.authorization.getDecision({
      userId: by.id,
      permission: "project:view",
      scope: { tier: "project", id: projectId },
    });
    return denialReason === "personal-project-private";
  }

  /** Governance names each person's project, id included, so to its readers this adds nothing. */
  private seesGovernance({
    organizationId,
    by,
  }: Pick<AskedProject, "organizationId" | "by">): Promise<boolean> {
    return this.deps.authorization.hasPermission({
      userId: by.id,
      permission: "governance:view",
      organizationId,
    });
  }

  /** The project when it is closed to the reader; for an aggregate, one it leaves out. */
  private async findClosedId({
    organizationId,
    projectId,
    by,
  }: AskedProject): Promise<string | undefined> {
    const [aggregate] = await this.deps.projects.findAggregate({ aggregateProjectId: projectId });
    if (aggregate && (aggregate.organizationId !== organizationId || !aggregate.rule)) {
      return undefined;
    }
    const [closedId] = await this.deps.authorization.findClosedPersonalProjects({
      organizationId,
      projectIds: await this.projectsReadBy({ organizationId, projectId, rule: aggregate?.rule }),
      asker: { type: "user", id: by.id },
      permission: aggregate ? "traces:view" : "project:view",
    });
    return closedId;
  }

  /** The project itself, or the members an aggregate's rule names, within this organisation. */
  private projectsReadBy({
    organizationId,
    projectId,
    rule,
  }: {
    organizationId: string;
    projectId: string;
    rule: AggregateRule | null | undefined;
  }): Promise<string[]> {
    if (rule && rule.kind !== "explicit") {
      return this.deps.projects.findPersonalProjectIds({ organizationId });
    }
    const projectIds = rule ? rule.projectIds : [projectId];
    return this.deps.projects.findReadableProjectIds({ organizationId, projectIds });
  }
}
