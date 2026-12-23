import type { AuditLogApi } from "@langwatch/audit-log-contract";
import {
  type AuthzAccessBinding,
  type AuthzApi,
  type AuthzPrincipalRef,
  AuthzScopeNotFoundError,
} from "@langwatch/authz-contract";
import { emailActionParamsSchema, type TriggerSummary } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import type { AutomationClock } from "../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../repositories/trigger.repository.ts";
import {
  comparableEmail,
  isSave,
  type LastSaver,
  lastSaverOnRecord,
  SAVE_SET_ACTION,
  saverOf,
  UNNAMED_SAVER,
} from "../rules/automation-owner-hold.rules.ts";

const logger = createLogger("langwatch:automation:owner-hold");

/** How long one project's answer is reused: every matching trace asks. */
const PROJECT_TTL_MS = 10_000;
const MAX_CACHED_PROJECTS = 10_000;
const HISTORY_LIMIT = 100;

/** What the hold asks of authz: the rule itself is never built again here. */
export type AutomationHoldAuthorization = Pick<
  AuthzApi,
  | "findClosedPersonalProjects"
  | "getScope"
  | "listOrganizationBindings"
  | "listScopeBindings"
  | "passesOwnerOnlyRule"
>;

type AutomationOwnerHoldDeps = Readonly<{
  authorization: AutomationHoldAuthorization;
  projects: Pick<ProjectApi, "findOrganizationId" | "findPersonalWorkspaceOwner">;
  auditLog: Pick<AuditLogApi, "listEntityHistory">;
  triggers: Pick<TriggerRepository, "findById">;
  clock: AutomationClock;
}>;

/** What the hold reads of an automation, a report or an alert. */
type HeldSubject = Pick<
  TriggerSummary,
  "id" | "projectId" | "action" | "actionParams" | "monitorId" | "savedById"
>;

/** One project as the hold remembers it for a few seconds. */
type HeldProject = {
  readonly isPersonal: boolean;
  readonly organizationId: string | undefined;
  /** Whether nobody but its owner ever saved there; read once a row needs it. */
  isOwnersAlone?: boolean;
};

/**
 * Whether an automation waits for its personal project's owner: it carries what is inside, so it
 * runs only when whoever saved it last may look inside now (ADR-272, decision 8): the owner always,
 * an overseer while overseer access is on. Every dispatch asks here. A read that fails throws, so nothing is sent and the delivery retries.
 */
export class AutomationOwnerHoldService {
  static create(deps: AutomationOwnerHoldDeps): AutomationOwnerHoldService {
    return new AutomationOwnerHoldService(deps);
  }

  private readonly known = new Map<string, { project: HeldProject; until: number }>();

  private constructor(private readonly deps: AutomationOwnerHoldDeps) {}

  /** Ask with the row about to be sent, so its destination and its saver belong together. */
  async isHeld(trigger: HeldSubject): Promise<boolean> {
    const { id: triggerId, projectId } = trigger;
    const isHeld = await this.isHeldIn({ project: await this.projectOf(projectId), trigger });
    if (isHeld) {
      logger.info(
        { projectId, triggerId },
        "Automation held: nobody who may look inside its personal project is known to have saved it last",
      );
    }
    return isHeld;
  }

  /** The ids, of one project's triggers given, that are held. */
  async findHeld({
    projectId,
    triggers,
  }: {
    projectId: string;
    triggers: readonly HeldSubject[];
  }): Promise<ReadonlySet<string>> {
    if (triggers.length === 0) return new Set();
    const project = await this.projectOf(projectId);
    const held = await Promise.all(
      triggers.map(async (trigger) =>
        (await this.isHeldIn({ project, trigger })) ? [trigger.id] : [],
      ),
    );
    return new Set(held.flat());
  }

  private async isHeldIn({
    project,
    trigger,
  }: {
    project: HeldProject;
    trigger: HeldSubject;
  }): Promise<boolean> {
    const { isPersonal, organizationId } = project;
    if (!isPersonal) return false;
    if (organizationId === undefined) return true;
    const { projectId, savedById } = trigger;
    const saver = savedById ? saverOf(savedById) : await this.findSaverOnRecord(trigger);
    if (saver.kind === "person") {
      return this.isClosedTo({ organizationId, projectId, userId: saver.userId });
    }
    if (saver.kind === "unrecorded") {
      project.isOwnersAlone ??= await this.findIsOwnersAlone({ organizationId, projectId });
      if (project.isOwnersAlone) return false;
    }
    return !(await this.mailsOnlyOwner({ organizationId, trigger }));
  }

  /** A project whose organisation cannot be found counts as personal, and is asked about again. */
  private async projectOf(projectId: string): Promise<HeldProject> {
    const now = this.deps.clock.now().epochMilliseconds;
    const hit = this.known.get(projectId);
    if (hit && hit.until > now) return hit.project;

    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (organizationId === undefined) return { isPersonal: true, organizationId };
    // Every personal project is closed to nobody in particular, whatever overseer access says.
    const personal = await this.deps.authorization.findClosedPersonalProjects({
      organizationId,
      projectIds: [projectId],
      asker: { type: "anonymous" },
    });
    const project: HeldProject = { isPersonal: personal.size > 0, organizationId };
    if (this.known.size >= MAX_CACHED_PROJECTS) this.known.clear();
    this.known.set(projectId, { project, until: now + PROJECT_TTL_MS });
    return project;
  }

  private async isClosedTo({
    organizationId,
    projectId,
    userId,
  }: {
    organizationId: string;
    projectId: string;
    userId: string;
  }): Promise<boolean> {
    const closed = await this.deps.authorization.findClosedPersonalProjects({
      organizationId,
      projectIds: [projectId],
      asker: { type: "user", id: userId },
    });
    return closed.size > 0;
  }

  /** For a row that keeps no saver. One saved since it was read is not judged by the new save. */
  private async findSaverOnRecord(trigger: HeldSubject): Promise<LastSaver> {
    const { id, projectId, monitorId } = trigger;
    const stored = await this.deps.triggers.findById({ triggerId: id, projectId });
    if (!stored || stored.savedById) return UNNAMED_SAVER;

    const { auditLog } = this.deps;
    const asked = { projectId, succeededOnly: true, limit: HISTORY_LIMIT };
    const [changes, sets] = await Promise.all([
      auditLog.listEntityHistory({
        ...asked,
        actionPrefix: "automation.",
        entityId: id,
        argumentNames: ["triggerId"],
        includesTarget: true,
      }),
      monitorId
        ? auditLog.listEntityHistory({
            ...asked,
            actionPrefix: SAVE_SET_ACTION,
            entityId: monitorId,
            argumentNames: ["monitorId"],
          })
        : [],
    ]);
    const isCut = [changes, sets].some((rows) => rows.length >= HISTORY_LIMIT);
    return lastSaverOnRecord({ changes, sets, isCut });
  }

  /**
   * Whether only the owner can have made a save nobody recorded, as one by API key was not at first:
   * every grant on the project and its team is the owner's own, and no save there is anybody else's.
   */
  private async findIsOwnersAlone({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<boolean> {
    const { auditLog, authorization } = this.deps;
    const teamId = await this.findTeamId(projectId);
    if (teamId === null) return false;
    const bindings = await Promise.all([
      authorization.listScopeBindings({
        organizationId,
        scopeType: "PROJECT",
        scopeIds: [projectId],
      }),
      authorization.listScopeBindings({ organizationId, scopeType: "TEAM", scopeIds: [teamId] }),
    ]);
    const holders = bindings.flat();
    const people = [...new Set(holders.flatMap(({ userId }) => (userId ? [userId] : [])))];
    if (people.length === 0) return false;

    const scope = { type: "project", id: projectId } as const;
    const areOwners = await Promise.all(
      principalsOf(holders).map(
        async (asker) => asker !== null && authorization.passesOwnerOnlyRule({ asker, scope }),
      ),
    );
    if (areOwners.includes(false)) return false;

    const byOthers = await auditLog.listEntityHistory({
      projectId,
      actionPrefix: "automation.",
      argumentNames: [],
      exceptUserIds: people,
      succeededOnly: true,
      limit: HISTORY_LIMIT,
    });
    return byOthers.length < HISTORY_LIMIT && !byOthers.some(isSave);
  }

  /** Null where the project is gone. */
  private async findTeamId(projectId: string): Promise<string | null> {
    try {
      const scope = await this.deps.authorization.getScope({ projectId });
      return scope.type === "project" ? scope.teamId : null;
    } catch (error) {
      if (AuthzScopeNotFoundError.is(error)) return null;
      throw error;
    }
  }

  private async mailsOnlyOwner({
    organizationId,
    trigger: { action, actionParams, projectId },
  }: {
    organizationId: string;
    trigger: HeldSubject;
  }): Promise<boolean> {
    if (action !== "SEND_EMAIL") return false;
    const members = emailActionParamsSchema.safeParse(actionParams).data?.members ?? [];
    if (members.length === 0) return false;

    const workspace = await this.deps.projects.findPersonalWorkspaceOwner({
      organizationId,
      scopeId: projectId,
    });
    const userId = workspace?.ownerUserId;
    if (!userId || (await this.isClosedTo({ organizationId, projectId, userId }))) return false;
    const bindings = await this.deps.authorization.listOrganizationBindings({ organizationId });
    const own = new Set(
      bindings.flatMap(({ user }) =>
        user?.id === userId && user.email ? [comparableEmail(user.email)] : [],
      ),
    );
    return members.every((member) => own.has(comparableEmail(member)));
  }
}

/** Whom these grants are for, each once; null stands for a group. */
function principalsOf(bindings: readonly AuthzAccessBinding[]): (AuthzPrincipalRef | null)[] {
  const principals = new Map<string, AuthzPrincipalRef | null>();
  for (const { userId, apiKeyId } of bindings) {
    if (userId) principals.set(`user:${userId}`, { type: "user", id: userId });
    else if (apiKeyId) principals.set(`apiKey:${apiKeyId}`, { type: "apiKey", id: apiKeyId });
    else principals.set("group", null);
  }
  return [...principals.values()];
}

/** The hold as the dispatchers and the lists ask it. */
export type AutomationHolds = Pick<AutomationOwnerHoldService, "isHeld" | "findHeld">;
