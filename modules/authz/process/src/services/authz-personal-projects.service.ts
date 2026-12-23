import {
  type ApiKeyOrigin,
  type AuthzAsker,
  type AuthzDecision,
  type AuthzEngine,
  type AuthzFindClosedPersonalProjectsInput,
  type AuthzPersonalProjectLooksInput,
  type AuthzPrincipalRef,
  type AuthzScopeRef,
  isKeptOnPersonalProject,
  PERSONAL_PROJECT_VIEWER_PERMISSIONS,
  type PersonalProject,
  type PersonalProjectAccess,
  personalProjectAccess,
  type PersonalProjectLook,
  type PersonalProjectSwitches,
  scopeOrganizationId,
} from "@langwatch/authz-contract";

import type { AuthzReadRepository } from "../repositories/authz-read.repository.ts";
import type { AuthzCollectorService } from "./authz-collector.service.ts";
import type { AuthzGrantSnapshotService } from "./authz-grant-snapshot.service.ts";
import type { AuthzPersonalProjectLookService } from "./authz-personal-project-look.service.ts";

type ListedScope = Extract<AuthzScopeRef, { type: "project" | "team" }>;
type PersonalFacts = Readonly<{ isPersonal: boolean; ownerUserId: string | null }>;
type StatedFacts = { isStated: true; facts: PersonalFacts } | { isStated: false };

/** One personal project as the rule judged it for one asker and one permission. */
export type JudgedPersonalProject = Readonly<{
  projectId: string;
  ownerUserId: string | null;
  /** What may open it: `closed` too where only a direct grant could, and none carries the read. */
  access: PersonalProjectAccess;
  /** Set when the engine allows the read for a reason that is recorded. */
  look?: PersonalProjectLook | undefined;
}>;

/** The personal projects among many; empty, whoever asks, where the rule has nothing to say. */
export type JudgedPersonalProjects = Readonly<{
  keyOrigin: ApiKeyOrigin | null;
  isOpen: boolean;
  projects: readonly JudgedPersonalProject[];
}>;

export const NO_PERSONAL_PROJECTS: JudgedPersonalProjects = {
  keyOrigin: null,
  isOpen: false,
  projects: [],
};

const SHARED: PersonalFacts = { isPersonal: false, ownerUserId: null };
const SEALED: PersonalProjectSwitches = { isSealed: true, isOpen: false };

type AuthzPersonalProjectsOptions = {
  engine: Pick<AuthzEngine, "decideWithCeiling">;
  reader: Pick<
    AuthzReadRepository,
    "findPersonalProjects" | "findPersonalTeams" | "findProjectOwnerships"
  >;
  collector: Pick<AuthzCollectorService, "findPersonalOwner">;
  snapshots: Pick<AuthzGrantSnapshotService, "collectWithOwnerCeiling">;
  switchesOf: (input: { organizationId: string }) => Promise<PersonalProjectSwitches>;
  looks: Pick<AuthzPersonalProjectLookService, "record">;
};

/** What the engine's personal-project rule needs, read only where the rule can apply. */
export class AuthzPersonalProjectsService {
  static create(options: AuthzPersonalProjectsOptions): AuthzPersonalProjectsService {
    return new AuthzPersonalProjectsService(options);
  }

  private constructor(private readonly options: AuthzPersonalProjectsOptions) {}

  /** The personal project at a scope; null, with nothing read, when every permission is kept. */
  async findAt({
    scope,
    permissions,
  }: {
    scope: AuthzScopeRef;
    permissions: readonly string[];
  }): Promise<PersonalProject | null> {
    if (scope.type === "organization" || permissions.every(isKeptOnPersonalProject)) return null;
    const stated = statedFactsOf(scope);
    const { isPersonal, ownerUserId } = stated.isStated
      ? stated.facts
      : await this.options.collector.findPersonalOwner(scope);
    if (!isPersonal) return null;
    const switches = await this.options.switchesOf({ organizationId: scope.organizationId });
    return { ownerUserId, ...switches };
  }

  /** Whether a person or key is let into the personal project at a scope, with no permission named:
   *  one let in by a direct grant alone must carry every view. */
  async letsIn({
    personalProject,
    scope,
    principal,
  }: {
    personalProject: PersonalProject;
    scope: ListedScope;
    principal: AuthzPrincipalRef;
  }): Promise<boolean> {
    const { organizationId } = scope;
    const asker = await this.options.snapshots.collectWithOwnerCeiling({
      principal,
      organizationId,
    });
    return this.isLetIn({ personalProject, scope, asker, permission: undefined });
  }

  /** The engine's answer with the right to look left out: it shows, and changes nothing. Null where
   *  overseer access is on and the asker does not come in by the right: the route's own permission
   *  decides, as in a shared project. */
  async decideChange({
    personalProject,
    scope,
    principal,
    permission,
  }: {
    personalProject: PersonalProject;
    scope: ListedScope;
    principal: AuthzPrincipalRef;
    permission: string;
  }): Promise<AuthzDecision | null> {
    const { organizationId } = scope;
    const asker = await this.options.snapshots.collectWithOwnerCeiling({
      principal,
      organizationId,
    });
    const decision = this.decide({ personalProject, scope, asker, permission });
    if (!personalProject.isOpen) return decision;
    if (decision.personalProjectLook?.because !== "right") return null;
    return this.decide({ personalProject: null, scope, asker, permission });
  }

  /** The personal ones among many scopes, the shared ones settled in one read per kind. */
  async findAtEach({
    scopes,
    permissions,
  }: {
    scopes: readonly ListedScope[];
    permissions: readonly string[];
  }): Promise<ReadonlyMap<AuthzScopeRef, PersonalProject>> {
    if (permissions.every(isKeptOnPersonalProject)) return new Map();
    const facts = await this.factsOfEach(scopes);
    const personal = scopes.flatMap((scope) => {
      const found = facts.get(scope);
      return found?.isPersonal ? [{ scope, ownerUserId: found.ownerUserId }] : [];
    });
    const switches = await this.switchesOfEach(personal.map(({ scope }) => scope));
    return new Map(
      personal.map(({ scope, ownerUserId }) => {
        const said = switches.get(scopeOrganizationId(scope));
        return [scope, { ownerUserId, ...(said ?? SEALED) }];
      }),
    );
  }

  /** The projects among these whose content is closed to the asker; see `AuthzApi`. With overseer
   *  access on the rule closes none of the organization's own: grants alone decide. */
  async findClosed({
    organizationId,
    projectIds,
    asker,
    permission,
  }: AuthzFindClosedPersonalProjectsInput): Promise<ReadonlySet<string>> {
    if (permission !== undefined && isKeptOnPersonalProject(permission)) return new Set();
    const personal = await this.options.reader.findPersonalProjects({ projectIds });
    if (personal.length === 0) return new Set();

    const switches = await this.options.switchesOf({ organizationId });
    const collected =
      switches.isOpen || asker.type === "organizationAdmins"
        ? null
        : await this.options.snapshots.collectWithOwnerCeiling({
            principal: asker,
            organizationId,
          });
    const closed = personal.filter(({ projectId, teamId, ownerUserId, ...row }) => {
      if (row.organizationId !== organizationId) return true;
      if (!collected) return !switches.isOpen;
      return !this.isLetIn({
        personalProject: { ownerUserId, ...switches },
        scope: { type: "project", id: projectId, teamId, organizationId },
        asker: collected,
        permission,
      });
    });
    return new Set(closed.map(({ projectId }) => projectId));
  }

  /** How the rule answers this asker on each personal project among these, however many there are:
   *  one read for the projects, one for the switches and one snapshot of the asker. */
  async judgeEach({
    organizationId,
    projectIds,
    principal,
    permission,
  }: Omit<AuthzPersonalProjectLooksInput, "impersonatorId">): Promise<JudgedPersonalProjects> {
    if (projectIds.length === 0 || isKeptOnPersonalProject(permission)) return NO_PERSONAL_PROJECTS;
    const personal = await this.options.reader.findPersonalProjects({ projectIds });
    if (personal.length === 0) return NO_PERSONAL_PROJECTS;

    const [switches, asker] = await Promise.all([
      this.options.switchesOf({ organizationId }),
      this.options.snapshots.collectWithOwnerCeiling({ principal, organizationId }),
    ]);
    const projects = personal.map((row): JudgedPersonalProject => {
      const { projectId, teamId, ownerUserId } = row;
      if (row.organizationId !== organizationId)
        return { projectId, ownerUserId, access: "closed" };
      const personalProject = { ownerUserId, ...switches };
      const scope = { type: "project", id: projectId, teamId, organizationId } as const;
      const access = personalProjectAccess({ personalProject, scope, asker, permission });
      const { allowed, personalProjectLook } = this.options.engine.decideWithCeiling({
        keyGrants: asker.grants,
        ownerGrants: asker.ownerGrants,
        keyOrigin: asker.keyOrigin,
        permission,
        scope,
        personalProject,
      });
      return {
        projectId,
        ownerUserId,
        access: access === "direct-grant" && !allowed ? "closed" : access,
        look: allowed ? personalProjectLook : undefined,
      };
    });
    return { keyOrigin: asker.keyOrigin, isOpen: switches.isOpen, projects };
  }

  /** Other people's projects among these that the asker sees inside; see `AuthzApi`. */
  async findLooks(input: AuthzPersonalProjectLooksInput): Promise<ReadonlySet<string>> {
    const { projects } = await this.judgeEach(input);
    return new Set(
      projects.flatMap(({ projectId, look }) =>
        look && look.because !== "own" ? [projectId] : [],
      ),
    );
  }

  /** Records one bulk read's look into the personal projects among these; see `AuthzApi`. */
  async recordLooks(input: AuthzPersonalProjectLooksInput): Promise<void> {
    const { projects, ...asked } = await this.judgeEach(input);
    const { principal, organizationId, permission, impersonatorId } = input;
    await this.options.looks.record({
      ...asked,
      principal,
      organizationId,
      permission,
      impersonatorId,
      opened: projects.flatMap(({ projectId, look }) =>
        look ? [{ type: "project" as const, id: projectId, ...look }] : [],
      ),
    });
  }

  /** With a permission named, the engine's own answer. With none, someone let in by a direct grant
   *  must carry every view, since nothing says which one is about to be read. */
  private isLetIn({
    personalProject,
    scope,
    asker,
    permission,
  }: {
    personalProject: PersonalProject;
    scope: AuthzScopeRef;
    asker: AuthzAsker;
    permission: string | undefined;
  }): boolean {
    const allows = (asked: string) =>
      this.decide({ personalProject, scope, asker, permission: asked }).allowed;
    if (permission !== undefined) return allows(permission);
    const access = personalProjectAccess({ personalProject, scope, asker });
    if (access !== "direct-grant") return access !== "closed";
    return [...PERSONAL_PROJECT_VIEWER_PERMISSIONS].every(allows);
  }

  private decide({
    personalProject,
    scope,
    asker,
    permission,
  }: {
    /** Null to ask what the grants alone answer. */
    personalProject: PersonalProject | null;
    scope: AuthzScopeRef;
    asker: AuthzAsker;
    permission: string;
  }): AuthzDecision {
    return this.options.engine.decideWithCeiling({
      keyGrants: asker.grants,
      ownerGrants: asker.ownerGrants,
      keyOrigin: asker.keyOrigin,
      permission,
      scope,
      personalProject,
    });
  }

  /**
   * One read says of every project whether it is personal, and one finds the personal teams.
   * A scope neither settles, such as an unknown one, is looked up by itself.
   */
  private async factsOfEach(
    scopes: readonly ListedScope[],
  ): Promise<ReadonlyMap<ListedScope, PersonalFacts>> {
    const { reader, collector } = this.options;
    const unread = scopes.filter((scope) => !statedFactsOf(scope).isStated);
    const idsOf = (type: ListedScope["type"]) =>
      unread.flatMap((scope) => (scope.type === type ? [scope.id] : []));
    const projectIds = idsOf("project");
    const teamIds = idsOf("team");
    const [projects, teams] = await Promise.all([
      projectIds.length === 0 ? [] : reader.findProjectOwnerships({ projectIds }),
      teamIds.length === 0 ? [] : reader.findPersonalTeams({ teamIds }),
    ]);
    const known = {
      project: new Map(projects.map((row): [string, PersonalFacts] => [row.projectId, row])),
      // A shared project sits in a shared team, so its own read settles the team too.
      team: new Map([
        ...projects.flatMap((row): [string, PersonalFacts][] =>
          row.isPersonal ? [] : [[row.teamId, SHARED]],
        ),
        ...teams.map(({ teamId, ownerUserId }): [string, PersonalFacts] => [
          teamId,
          { isPersonal: true, ownerUserId },
        ]),
      ]),
    };
    const found = await Promise.all(
      scopes.map(async (scope): Promise<[ListedScope, PersonalFacts]> => {
        const stated = statedFactsOf(scope);
        if (stated.isStated) return [scope, stated.facts];
        return [
          scope,
          known[scope.type].get(scope.id) ?? (await collector.findPersonalOwner(scope)),
        ];
      }),
    );
    return new Map(found);
  }

  private async switchesOfEach(
    scopes: readonly ListedScope[],
  ): Promise<ReadonlyMap<string, PersonalProjectSwitches>> {
    const switches = new Map<string, PersonalProjectSwitches>();
    for (const organizationId of new Set(scopes.map(scopeOrganizationId))) {
      switches.set(organizationId, await this.options.switchesOf({ organizationId }));
    }
    return switches;
  }
}

/** What a scope already says; not stated when it leaves out whether it is personal, or whose. */
function statedFactsOf({
  isPersonal,
  ownerUserId,
}: Exclude<AuthzScopeRef, { type: "organization" }>): StatedFacts {
  if (isPersonal === false) {
    return { isStated: true, facts: { isPersonal, ownerUserId: null } };
  }
  if (isPersonal === undefined || ownerUserId === undefined) return { isStated: false };
  return { isStated: true, facts: { isPersonal, ownerUserId } };
}
