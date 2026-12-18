/**
 * A turn a module starts for a person who is not at the keyboard, such as a scheduled insights
 * run. It acts as that person as they are now, and it only reads: the turn below it mints an
 * allowlisted key and asks for no GitHub token. ORDER IS THE CONTRACT: every refusal comes first.
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LangyConversationGoneError,
  LangyConversationNotFoundError,
  type LangyConversationVisibility,
  type LangyStartUnattendedTurnInput,
  LangyUnattendedTurnRefusedError,
} from "@langwatch/langy-contract";
import {
  AggregateProjectIsReadOnlyError,
  isAggregateProjectKind,
  ProjectNotFoundError,
  type ProjectApi,
} from "@langwatch/project-contract";

import type { LangyConversationOwnership } from "../../../rules/langy-conversation-scope.rules.ts";
import { LangyAccessService } from "../../../services/langy-access.service.ts";
import type { LangyActorUserReader } from "../../../services/langy-actor-session.service.ts";
import {
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import type { StartConversationTurnInput } from "./langy-turn-shared.service.ts";
import type { LangyTurnsBoundsService } from "./langy-turns-bounds.service.ts";

type UnattendedTurnStart = StartConversationTurnInput & {
  unattended: NonNullable<StartConversationTurnInput["unattended"]>;
};

type LangyUnattendedTurnMembers = Readonly<{
  users: LangyActorUserReader;
  projects: Pick<ProjectApi, "findIdentity">;
  featureFlags: FeatureFlagApi;
  bounds: Pick<LangyTurnsBoundsService, "assertUnattendedTurnWithinBounds">;
  turns: {
    startUnattendedTurn(input: UnattendedTurnStart): Promise<{
      conversationId: string;
      turnId: string;
    }>;
  };
  /** Reads a schedule's conversation before a run continues it (insight ADR-005 D1). */
  conversations: {
    findOwnership(input: {
      id: string;
      projectId: string;
      userId: string;
    }): Promise<LangyConversationOwnership>;
    findByIdVisible(input: {
      id: string;
      projectId: string;
      userId: string;
    }): Promise<{ origin: string; visibility: string } | null>;
  };
  /** Release, then live membership (ADR-232 decision 6); absent, team Langy is off. */
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
}>;

export class LangyUnattendedTurnService {
  static create(members: LangyUnattendedTurnMembers): LangyUnattendedTurnService {
    return new LangyUnattendedTurnService(members);
  }

  private constructor(private readonly members: LangyUnattendedTurnMembers) {}

  async start(
    input: LangyStartUnattendedTurnInput,
  ): Promise<{ conversationId: string; turnId: string }> {
    const { users, projects, featureFlags, bounds, turns } = this.members;
    const user = await users.findById({ id: input.userId });
    if (!user) throw new LangyUnattendedTurnRefusedError("langy_unattended_actor_missing");
    // Nobody acts for an account that was retired, whatever membership it still holds.
    if (user.deactivatedAt !== null) {
      throw new LangyUnattendedTurnRefusedError("langy_unattended_actor_deactivated");
    }
    const session = { user: { id: user.id, name: user.name, email: user.email } };

    const project = await projects.findIdentity(input.projectId);
    if (!project) throw new ProjectNotFoundError();
    if (isAggregateProjectKind(project.kind)) throw new AggregateProjectIsReadOnlyError();

    const hasAccess = await LangyAccessService.create({ featureFlags }).hasAccess({
      user: session.user,
      projectId: project.id,
      organizationId: project.organizationId,
    });
    if (!hasAccess) throw new LangyUnattendedTurnRefusedError("langy_unattended_no_langy_access");
    const visibility = input.visibility ?? LANGY_CONVERSATION_VISIBILITY.PRIVATE;
    if (visibility === LANGY_CONVERSATION_VISIBILITY.TEAM) {
      await this.refuseUnlessOnTeam({ projectId: project.id, userId: user.id });
    }
    if (input.conversationId) {
      await this.refuseUnlessRun({
        projectId: project.id,
        userId: user.id,
        conversationId: input.conversationId,
        visibility,
      });
    }

    // A run writes only into a run conversation: a new one, or its schedule's own.
    return turns.startUnattendedTurn({
      projectId: project.id,
      idempotencyKey: input.idempotencyKey,
      session,
      requestedConversationId: input.conversationId ?? null,
      ...(input.visibility && !input.conversationId ? { visibility: input.visibility } : {}),
      messages: [{ role: "user", parts: [{ type: "text", text: input.text }] }],
      isRetry: false,
      turnContext: {},
      unattended: {
        title: input.title,
        // Counted by the turn once it is claimed, so a replay of the same turn counts nothing.
        countTurn: input.isExemptFromRateLimit
          ? async () => {}
          : () => bounds.assertUnattendedTurnWithinBounds({ projectId: project.id }),
        ...(input.heldKeyMinRemainingMs
          ? { heldKeyMinRemainingMs: input.heldKeyMinRemainingMs }
          : {}),
      },
    });
  }

  /** A team run needs team Langy released and the person on the team, asked now. */
  private async refuseUnlessOnTeam({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<void> {
    const answer = await LangyTeamReadGateService.answerOf({
      gate: this.members.teamGate,
      projectId,
      userId,
    }).catch(() => LANGY_TEAM_READ.NO_TEAM);
    if (answer !== LANGY_TEAM_READ.MEMBER) {
      throw new LangyUnattendedTurnRefusedError("langy_unattended_team_unavailable");
    }
  }

  /**
   * A run continues only a run conversation of its own visibility, so it never writes into a
   * person's chat. Archived or missing is gone, for the schedule to start a new one.
   */
  private async refuseUnlessRun({
    projectId,
    userId,
    conversationId,
    visibility,
  }: {
    projectId: string;
    userId: string;
    conversationId: string;
    visibility: LangyConversationVisibility;
  }): Promise<void> {
    const { conversations } = this.members;
    const ownership = await conversations.findOwnership({ id: conversationId, projectId, userId });
    if (ownership === "archived" || ownership === "missing") {
      throw new LangyConversationGoneError(conversationId);
    }
    const current = await conversations.findByIdVisible({ id: conversationId, projectId, userId });
    if (!current) throw new LangyConversationNotFoundError(conversationId);
    if (current.origin !== LANGY_CONVERSATION_ORIGIN.RUN || current.visibility !== visibility) {
      throw new LangyUnattendedTurnRefusedError("langy_unattended_not_a_run");
    }
  }
}
