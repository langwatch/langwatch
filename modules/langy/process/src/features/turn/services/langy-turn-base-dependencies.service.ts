import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_WORKER_KEY_ROLE,
  LangyConversationNotFoundError,
  LangyConversationVisibilityMismatchError,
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
import { langyTurnKeyRoleOf } from "../../../rules/langy-turn-key-role.rules.ts";
import {
  type AskTeam,
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import type { LangyEnsuredConversation } from "../../conversation/services/langy-conversation-lifecycle.service.ts";
import type { LangyTurnServiceDeps } from "./langy-turn-shared.service.ts";

const logger = createLogger("langwatch:langy:turn-dependencies");

/** The team answer of a turn that needs none. */
const noTeam: AskTeam = () => Promise.resolve(LANGY_TEAM_READ.NO_TEAM);

/**
 * A send meant as private never lands in an existing team conversation. Team words into an
 * existing private one stay allowed: the conversation keeps its kind and nothing leaks.
 */
function refusePrivateIntoTeam({
  requested,
  conversation,
}: {
  requested: LangyConversationVisibility | undefined;
  conversation: LangyEnsuredConversation;
}): void {
  if (conversation.isNew || requested !== LANGY_CONVERSATION_VISIBILITY.PRIVATE) return;
  if (conversation.visibility !== LANGY_CONVERSATION_VISIBILITY.TEAM) return;
  throw new LangyConversationVisibilityMismatchError(conversation.id);
}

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
    /** The API key that started the turn, when one did. */
    startedByApiKeyId?: string;
  }): ReturnType<LangyTurnBaseDependenciesService["enrich"]> {
    const project = await this.refuseOnAggregate(input);
    // The turn's one team answer, handed to every check so no two disagree (ADR-232 decision 6).
    const asked = LangyTeamReadGateService.askOnce({
      gate: input.deps.teamGate,
      projectId: input.projectId,
      userId: input.userId,
    });
    const conversation = await input.deps.conversations.ensureConversation({
      projectId: input.projectId,
      userId: input.userId,
      conversationId: input.requestedConversationId,
      ...(input.adoptConversationId ? { adoptUnknownId: true } : {}),
      team: asked,
    });
    refusePrivateIntoTeam({ requested: input.visibility, conversation });
    // No answer can change an existing private conversation, so its turn never asks membership.
    const team = conversation.visibility === LANGY_CONVERSATION_VISIBILITY.PRIVATE ? noTeam : asked;
    const current = await this.readCurrent(input, conversation, team);
    // Known before any credential is asked for, so a read-only turn never mints a GitHub token.
    const readOnly = this.isReadOnly(input, { conversation, current });
    const results = await this.read({ ...input, readOnly });
    const resolved = this.requireResolved(input.projectId, results);
    const newConversationScope = await this.newConversationScope({
      input,
      project,
      conversation,
      team,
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
      team,
    });
  }

  /**
   * The continued conversation as its writer sees it; null for a new one or one gone from view.
   * A team conversation gone from view refuses: it never continues as a private read-only turn.
   */
  private async readCurrent(
    { deps, projectId, userId }: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0],
    conversation: LangyEnsuredConversation,
    team: AskTeam,
  ) {
    if (conversation.isNew) return null;
    const { id } = conversation;
    const current = await deps.conversations.findByIdVisible({ id, projectId, userId, team });
    if (!current && conversation.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) {
      throw new LangyConversationNotFoundError(id);
    }
    return current;
  }

  /**
   * What a new conversation records about its scope (ADR-232), or undefined when it records
   * nothing new. A failed team answer only takes team away: it starts private, as while off.
   */
  private async newConversationScope({
    input,
    project,
    conversation,
    team,
  }: {
    input: Parameters<LangyTurnBaseDependenciesService["resolve"]>[0];
    project: Project | null;
    conversation: LangyEnsuredConversation;
    team: AskTeam;
  }): Promise<LangyNewConversationScope | undefined> {
    if (!conversation.isNew || !project) return undefined;
    const answer = await team().catch((error: unknown) => {
      logger.warn({ error, projectId: input.projectId }, "team gate failed; starting private");
      return LANGY_TEAM_READ.NO_TEAM;
    });
    return deriveLangyConversationScope({
      project,
      requested: input.visibility,
      teamReleased: answer !== LANGY_TEAM_READ.NO_TEAM,
      isTeamMember: answer === LANGY_TEAM_READ.MEMBER,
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
      conversation: LangyEnsuredConversation;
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
      conversation: LangyEnsuredConversation;
      readOnly: boolean;
      newConversationScope: LangyNewConversationScope | undefined;
      visibility: LangyConversationVisibility;
      team: AskTeam;
    },
  ) {
    const credentials = resolved.credentials;
    if (resolved.egress) {
      credentials.egressAllowlist = resolved.egress;
    }
    const keyRole = langyTurnKeyRoleOf(resolved);
    // Rides the probe and the envelope: the worker manager reuses a worker only for this role.
    credentials.langwatchKeyRole = keyRole;
    // Rides the probe, the envelope and the handoff, so every mint of this turn names it. A team
    // turn runs on the project's key, which is the same whoever started it.
    if (input.startedByApiKeyId && keyRole !== LANGY_WORKER_KEY_ROLE.TEAM) {
      credentials.startedByApiKeyId = input.startedByApiKeyId;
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
      /** The key the turn runs on, decided once: the worker access and warm switch on it. */
      keyRole,
      newConversationScope: resolved.newConversationScope,
      team: resolved.team,
    };
  }
}
