import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LangyEgressMisconfiguredError,
  LangyModelNotConfiguredError,
  type LangyConversationVisibility,
  type LangyCredentialSession,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import {
  AggregateProjectIsReadOnlyError,
  isAggregateProjectKind,
  type Project,
} from "@langwatch/project-contract";

import {
  type LangyNewConversationScope,
  deriveLangyConversationScope,
} from "../../../rules/langy-conversation-scope.rules.ts";
import type { LangyTurnServiceDeps } from "./langy-turn-shared.service.ts";

const logger = createLogger("langwatch:langy:turn-dependencies");

export class LangyTurnBaseDependenciesService {
  private constructor() {}

  static create(): LangyTurnBaseDependenciesService {
    return new LangyTurnBaseDependenciesService();
  }

  async resolve(input: {
    deps: LangyTurnServiceDeps;
    projectId: string;
    userId: string;
    session: LangyCredentialSession;
    requestedConversationId: string | null;
    adoptConversationId?: boolean;
    modelOverride?: string;
    /** A turn nobody is watching; it reads only, like every later turn of its conversation. */
    unattended?: boolean;
    /** The one repository a CI follow-up may reach; its LangWatch key stays read-only. */
    ciFollowUpRepository?: string;
    /** Asked for a new conversation; team only where team Langy is released. */
    visibility?: LangyConversationVisibility;
  }): ReturnType<LangyTurnBaseDependenciesService["enrich"]> {
    const project = await this.refuseOnAggregate(input);
    const conversation = await input.deps.conversations.ensureConversation({
      projectId: input.projectId,
      userId: input.userId,
      conversationId: input.requestedConversationId,
      ...(input.adoptConversationId ? { adoptUnknownId: true } : {}),
    });
    const current = await this.readCurrent(input, conversation);
    // Known before any credential is asked for, so a read-only turn never mints a GitHub token.
    const readOnly = this.isReadOnly(input, { conversation, current });
    const results = await this.read({ ...input, readOnly });
    const resolved = this.requireResolved(input.projectId, results);
    const newConversationScope = await this.newConversationScope({
      input,
      project,
      conversation,
      organizationId: resolved.credentials.organizationId,
    });
    // Decides the turn's key: a team turn runs on the project's, a private one on the person's.
    const visibility = conversation.isNew
      ? (newConversationScope?.visibility ?? LANGY_CONVERSATION_VISIBILITY.PRIVATE)
      : (current?.visibility ?? LANGY_CONVERSATION_VISIBILITY.PRIVATE);

    return this.enrich(input, {
      ...resolved,
      conversation,
      readOnly,
      newConversationScope,
      visibility,
    });
  }

  /** The continued conversation as its writer sees it; null for a new one or one gone from view. */
  private readCurrent(
    { deps, projectId, userId }: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0],
    conversation: { id: string; isNew: boolean },
  ) {
    if (conversation.isNew) return Promise.resolve(null);
    return deps.conversations.findByIdVisible({ id: conversation.id, projectId, userId });
  }

  /**
   * What a new conversation records about its scope (ADR-232), or null when it records nothing
   * new. The release is asked under the organisation, so an organisation-wide rule applies.
   */
  private async newConversationScope({
    input,
    project,
    conversation,
    organizationId,
  }: {
    input: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0];
    project: Project | null;
    conversation: { id: string; isNew: boolean };
    organizationId: string;
  }): Promise<LangyNewConversationScope | undefined> {
    const { teamRelease, teamMembers } = input.deps;
    if (!conversation.isNew || !project || !teamRelease) return undefined;
    const teamReleased = await teamRelease.isTeamReleased({
      user: input.session.user,
      projectId: input.projectId,
      organizationId,
    });
    const asksForTeam = teamReleased && input.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
    const isTeamMember =
      asksForTeam && teamMembers
        ? await teamMembers.isTeamMember({ userId: input.userId, projectId: input.projectId })
        : false;
    return deriveLangyConversationScope({
      project,
      requested: input.visibility,
      teamReleased,
      isTeamMember,
    });
  }

  /**
   * Whether the turn keeps the unattended ceiling: it is unattended, or it continues a run
   * conversation, whose history holds trace text nobody vetted. A conversation that can no
   * longer be read is treated as a run's.
   */
  private isReadOnly(
    {
      unattended,
      ciFollowUpRepository,
    }: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0],
    {
      conversation,
      current,
    }: {
      conversation: { id: string; isNew: boolean };
      current: { origin: string } | null;
    },
  ): boolean {
    if (unattended || ciFollowUpRepository) return true;
    if (conversation.isNew) return false;
    return current === null || current.origin === LANGY_CONVERSATION_ORIGIN.RUN;
  }

  /**
   * A turn writes a conversation, resolves a model and mints a key under the
   * project; an aggregate takes none of it (ADR-177 decision 8), so the refusal
   * comes first rather than whichever lookup fails on an aggregate.
   */
  private async refuseOnAggregate({
    deps,
    projectId,
  }: {
    deps: LangyTurnServiceDeps;
    projectId: string;
  }): Promise<Project | null> {
    const project = await deps.projects.findById(projectId);
    if (isAggregateProjectKind(project?.kind)) throw new AggregateProjectIsReadOnlyError();
    return project;
  }

  private read(
    input: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0] & { readOnly: boolean },
  ) {
    const { deps, projectId, session, modelOverride, readOnly, ciFollowUpRepository } = input;

    return Promise.allSettled([
      modelOverride ? Promise.resolve(null) : deps.models.resolve({ projectId }),
      deps.credentials.getOrProvision({
        projectId,
        session,
        mintSessionKey: false,
        ...(readOnly && !ciFollowUpRepository ? { mintGithubToken: false } : {}),
        ...(ciFollowUpRepository ? { repositoryFullName: ciFollowUpRepository } : {}),
      }),
      deps.credentials.findEgressAllowlist({ projectId }),
      deps.credentials.resolveMirrorTier({ projectId }),
    ]);
  }

  private requireResolved(
    projectId: string,
    [model, credentials, egress, mirror]: Awaited<
      ReturnType<LangyTurnBaseDependenciesService["read"]>
    >,
  ) {
    if (model.status === "rejected") {
      logger.warn({ error: model.reason, projectId }, "getVercelAIModel failed");

      throw new LangyModelNotConfiguredError();
    }

    if (credentials.status === "rejected") {
      throw credentials.reason;
    }

    if (egress.status === "rejected") {
      logger.error(
        { error: egress.reason, projectId },
        "failed to resolve Langy egress allow-list",
      );

      throw new LangyEgressMisconfiguredError();
    }

    return {
      model: model.value,
      credentials: credentials.value,
      egress: egress.value,
      mirror,
    };
  }

  private async enrich(
    input: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0],
    resolved: ReturnType<LangyTurnBaseDependenciesService["requireResolved"]> & {
      conversation: { id: string; isNew: boolean };
      readOnly: boolean;
      newConversationScope: LangyNewConversationScope | undefined;
      visibility: LangyConversationVisibility;
    },
  ) {
    const credentials = resolved.credentials;
    if (resolved.egress) {
      credentials.egressAllowlist = resolved.egress;
    }

    // A read-only turn reads customer trace text for one person: none of it is copied out.
    credentials.mirrorTier =
      resolved.mirror.status === "fulfilled" && !resolved.readOnly ? resolved.mirror.value : "skip";
    if (resolved.mirror.status === "rejected") {
      logger.warn(
        { error: resolved.mirror.reason, projectId: input.projectId },
        "failed to resolve Langy mirror tier",
      );
    }

    if (input.deps.harness) {
      credentials.harness = await input.deps.harness.resolve({
        userId: input.userId,
        projectId: input.projectId,
        organizationId: credentials.organizationId,
      });
    }

    return {
      speculativeConversation: resolved.conversation,
      credentials,
      resolvedModel: resolved.model?.modelId ?? null,
      readOnly: resolved.readOnly,
      newConversationScope: resolved.newConversationScope,
      visibility: resolved.visibility,
    };
  }
}
