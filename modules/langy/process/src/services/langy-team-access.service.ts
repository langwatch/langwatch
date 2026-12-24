import { permissionSatisfiedBy } from "@langwatch/authorization";
import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import {
  LANGY_TEAM_KEY_PERMISSIONS,
  type LangyTeamAccessDto,
  type LangyTeamMemberDto,
} from "@langwatch/langy-contract";
import { GroupNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import {
  AggregateProjectIsReadOnlyError,
  isAggregateProjectKind,
  type ProjectApi,
} from "@langwatch/project-contract";
import type { UserApi } from "@langwatch/user-contract";

import { noLangyTeamAccess } from "../rules/langy-panel-conversation-dto.rules.ts";
import type { LangyAccessService } from "./langy-access.service.ts";

/** People decided per listing; past it the list is the first ones found, as authz caps counts. */
const TEAM_MEMBERS_DECIDED_LIMIT = 500;
/** People decided at once: each decision is one read of that person's grants. */
const DECISIONS_AT_ONCE = 10;

type ProjectAuthzScope = Extract<Awaited<ReturnType<AuthzApi["getScope"]>>, { type: "project" }>;

/** The team half of the panel's answer; the panel adds the conversation to open on. */
export type LangyTeamRoster = Omit<LangyTeamAccessDto, "latestTeamConversationId">;

type LangyTeamAccessServiceOptions = {
  authz: Pick<AuthzApi, "getScope" | "effectivePermissions" | "listOrganizationBindings">;
  projects: Pick<ProjectApi, "findIdentity">;
  /** Who is in a group the organization grants a role to: authz knows the grant, not the people. */
  organizations: Pick<OrganizationApi, "getGroupWithScopeNames">;
  teamRelease: Pick<LangyAccessService, "isTeamReleased">;
  /** The person's email, so the release is targeted as the turn path targets it. */
  users: Pick<UserApi, "findById">;
};

/**
 * Who is on a scope's team: the people holding every permission of its team key, decided live on
 * every call and never stored (ADR-232 decision 6). Membership refuses an aggregate project as
 * read-only; the panel reads it as no team. A personal or unknown project has no team.
 */
export class LangyTeamAccessService {
  static create(options: LangyTeamAccessServiceOptions): LangyTeamAccessService {
    return new LangyTeamAccessService(options);
  }

  private constructor(private readonly deps: LangyTeamAccessServiceOptions) {}

  /** Membership alone: the release is the gate's question (`LangyTeamReadGateService`). */
  async isTeamMember({
    userId,
    projectId,
  }: {
    userId: string;
    projectId: string;
  }): Promise<boolean> {
    const scope = await this.findTeamScope({ projectId });
    if (!scope) return false;

    return this.holdsTeamKey({ userId, scope });
  }

  /**
   * Whether team Langy is released for this person under the project's organisation, targeted by
   * id and email as the turn path's session targets it, so every path answers alike.
   */
  async isTeamReleasedFor({
    userId,
    projectId,
    organizationId,
  }: {
    userId: string;
    projectId: string;
    organizationId: string;
  }): Promise<boolean> {
    const profile = await this.deps.users.findById({ id: userId });
    return this.deps.teamRelease.isTeamReleased({
      user: { id: userId, email: profile?.email ?? null },
      projectId,
      organizationId,
    });
  }

  /**
   * The panel's team answer: team, with every member's face, only for a person on the team. One
   * scope lookup serves both questions; an aggregate project answers no team rather than refusing.
   */
  async resolvePanelAccess({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<LangyTeamRoster> {
    const scope = await this.findTeamScope({ projectId }).catch((error: unknown) => {
      if (AggregateProjectIsReadOnlyError.is(error)) return null;
      throw error;
    });
    if (!scope) return noLangyTeamAccess();
    const { organizationId } = scope;
    if (!(await this.isTeamReleasedFor({ userId, projectId, organizationId }))) {
      return noLangyTeamAccess();
    }
    // Nobody outside the team learns who is in it.
    if (!(await this.holdsTeamKey({ userId, scope }))) return noLangyTeamAccess();

    return { canTeam: true, ...(await this.listTeamMembers({ scope, callerId: userId })) };
  }

  /** The key holders among the first candidates decided; the caller, who holds it, always. */
  private async listTeamMembers({
    scope,
    callerId,
  }: {
    scope: ProjectAuthzScope;
    callerId: string;
  }): Promise<Pick<LangyTeamRoster, "members" | "membersTruncated">> {
    const candidates = await this.findCandidates({ organizationId: scope.organizationId });
    const decided = candidates.slice(0, TEAM_MEMBERS_DECIDED_LIMIT);
    const members: LangyTeamMemberDto[] = [];
    for (let start = 0; start < decided.length; start += DECISIONS_AT_ONCE) {
      const batch = decided.slice(start, start + DECISIONS_AT_ONCE);
      const holds = await Promise.all(
        batch.map((candidate) => this.holdsTeamKey({ userId: candidate.userId, scope })),
      );
      members.push(...batch.filter((_, index) => holds[index]));
    }
    if (!members.some((member) => member.userId === callerId)) {
      members.push(await this.callerFace({ callerId, candidates }));
    }

    return { members, membersTruncated: candidates.length > TEAM_MEMBERS_DECIDED_LIMIT };
  }

  /** The caller's face from the candidates, or from their profile when no binding names them. */
  private async callerFace({
    callerId,
    candidates,
  }: {
    callerId: string;
    candidates: LangyTeamMemberDto[];
  }): Promise<LangyTeamMemberDto> {
    const listed = candidates.find((candidate) => candidate.userId === callerId);
    if (listed) return listed;
    const profile = await this.deps.users.findById({ id: callerId });
    return { userId: callerId, name: profile?.name ?? null, image: profile?.image ?? null };
  }

  /** Everyone the organization grants a role to, directly or through a group, once each. */
  private async findCandidates({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<LangyTeamMemberDto[]> {
    const bindings = await this.deps.authz.listOrganizationBindings({ organizationId });
    const candidates = new Map<string, LangyTeamMemberDto>();
    const groupIds = new Set<string>();
    for (const { user, groupId } of bindings) {
      if (groupId) groupIds.add(groupId);
      if (user && !candidates.has(user.id)) {
        candidates.set(user.id, teamMemberOf({ ...user, userId: user.id }));
      }
    }

    const groupMembers = await Promise.all(
      [...groupIds].map((groupId) => this.findGroupMembers({ organizationId, groupId })),
    );
    for (const member of groupMembers.flat()) {
      if (candidates.has(member.userId)) continue;
      candidates.set(member.userId, teamMemberOf(member));
    }

    return [...candidates.values()];
  }

  /** A group's members; a grant left behind by a deleted group reaches nobody. */
  private async findGroupMembers(input: { organizationId: string; groupId: string }) {
    const group = await this.deps.organizations
      .getGroupWithScopeNames(input)
      .catch((error: unknown) => {
        if (GroupNotFoundError.is(error)) return null;
        throw error;
      });

    return group?.members ?? [];
  }

  /** The project's authz scope when it can have a team, else null; an aggregate throws. */
  private async findTeamScope({
    projectId,
  }: {
    projectId: string;
  }): Promise<ProjectAuthzScope | null> {
    const project = await this.deps.projects.findIdentity(projectId);
    if (!project) return null;
    if (isAggregateProjectKind(project.kind)) throw new AggregateProjectIsReadOnlyError();
    if (project.isPersonal) return null;

    const scope = await this.deps.authz.getScope({ projectId }).catch((error: unknown) => {
      if (AuthzScopeNotFoundError.is(error)) return null;
      throw error;
    });
    return scope?.type === "project" ? scope : null;
  }

  private async holdsTeamKey({
    userId,
    scope,
  }: {
    userId: string;
    scope: ProjectAuthzScope;
  }): Promise<boolean> {
    const permissions = await this.deps.authz.effectivePermissions({
      principal: { type: "user", id: userId },
      scope,
    });
    const held = new Set<string>(permissions);

    return LANGY_TEAM_KEY_PERMISSIONS.every((requested) =>
      permissionSatisfiedBy({ granted: held, requested }),
    );
  }
}

/** A candidate's face and nothing more: the email a binding or group member carries stays here. */
function teamMemberOf({ userId, name, image }: LangyTeamMemberDto): LangyTeamMemberDto {
  return { userId, name, image };
}
