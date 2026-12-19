/**
 * A turn a module starts for a person who is not at the keyboard, such as a scheduled insights
 * run: it acts as that person as they are now, on an allowlisted key and no GitHub token. A team
 * turn has no person: it runs on the team key (ADR-232 d15). ORDER IS THE CONTRACT: refusals first.
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_TEAM_ACTOR_USER_ID,
  LangyConversationGoneError,
  LangyConversationNotFoundError,
  type LangyConversationVisibility,
  type LangyStartTeamUnattendedTurnInput,
  type LangyStartUnattendedTurnInput,
  LangyUnattendedTurnRefusedError,
  langyRunTurnContextOf,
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
  type AskTeam,
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import type { StartConversationTurnInput } from "./langy-turn-shared.service.ts";
import type { LangyTurnsBoundsService } from "./langy-turns-bounds.service.ts";

type UnattendedTurnStart = StartConversationTurnInput & {
  unattended: NonNullable<StartConversationTurnInput["unattended"]>;
};

/** Opens team-actor turns (ADR-232 decision 15); off, they are refused as team unavailable. */
export const LANGY_TEAM_UNATTENDED_TURN_FLAG =
  "release_langy_team_unattended_turn_enabled" as const;

/** The session a team turn carries: the team, never a person (ADR-232 decision 15). */
const TEAM_ACTOR_SESSION = { user: { id: LANGY_TEAM_ACTOR_USER_ID, name: null, email: null } };

function isTeamActor(
  input: LangyStartUnattendedTurnInput,
): input is LangyStartTeamUnattendedTurnInput {
  return input.actor?.kind === "team";
}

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
      team?: AskTeam;
    }): Promise<{ origin: string; visibility: string } | null>;
  };
  /** Release, then live membership (ADR-232 decision 6); absent, team Langy is off. */
  teamGate: Pick<LangyTeamReadGateService, "ask" | "askForTeam"> | null;
}>;

export class LangyUnattendedTurnService {
  static create(members: LangyUnattendedTurnMembers): LangyUnattendedTurnService {
    return new LangyUnattendedTurnService(members);
  }

  private constructor(private readonly members: LangyUnattendedTurnMembers) {}

  async start(
    input: LangyStartUnattendedTurnInput,
  ): Promise<{ conversationId: string; turnId: string }> {
    if (isTeamActor(input)) return this.startAsTeam(input);
    const { users, projects, featureFlags, turns } = this.members;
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
        countTurn: this.countTurnOf({ input, projectId: project.id }),
        ...(input.heldKeyMinRemainingMs
          ? { heldKeyMinRemainingMs: input.heldKeyMinRemainingMs }
          : {}),
      },
    });
  }

  /**
   * A team turn with no person in it: Langy and team-actor turns released for the project, and
   * team Langy on, asked once and handed to the turn, whose key is the team key it mints on it.
   */
  private async startAsTeam(
    input: LangyStartTeamUnattendedTurnInput,
  ): Promise<{ conversationId: string; turnId: string }> {
    const project = await this.members.projects.findIdentity(input.projectId);
    if (!project) throw new ProjectNotFoundError();
    if (isAggregateProjectKind(project.kind)) throw new AggregateProjectIsReadOnlyError();
    const target = { projectId: project.id, organizationId: project.organizationId };
    const hasAccess = await LangyAccessService.create({
      featureFlags: this.members.featureFlags,
    }).hasAccess({ user: TEAM_ACTOR_SESSION.user, ...target });
    if (!hasAccess) throw new LangyUnattendedTurnRefusedError("langy_unattended_no_langy_access");
    const team = await this.refuseUnlessTeamReleased(target);
    if (input.conversationId) {
      await this.refuseUnlessRun({
        projectId: project.id,
        userId: LANGY_TEAM_ACTOR_USER_ID,
        conversationId: input.conversationId,
        visibility: LANGY_CONVERSATION_VISIBILITY.TEAM,
        team,
      });
    }

    return this.members.turns.startUnattendedTurn({
      projectId: project.id,
      idempotencyKey: input.idempotencyKey,
      session: TEAM_ACTOR_SESSION,
      requestedConversationId: input.conversationId ?? null,
      ...(input.conversationId ? {} : { visibility: LANGY_CONVERSATION_VISIBILITY.TEAM }),
      messages: [{ role: "user", parts: [{ type: "text", text: input.text }] }],
      isRetry: false,
      turnContext: langyRunTurnContextOf(input.context ?? {}),
      unattended: {
        ...(input.title ? { title: input.title } : {}),
        countTurn: this.countTurnOf({ input, projectId: project.id }),
        teamActor: {
          team,
          ...(input.costAttribution ? { costAttribution: input.costAttribution } : {}),
          ...(input.source ? { source: input.source } : {}),
        },
      },
    });
  }

  /** Counted by the turn once it is claimed, so a replay of the same turn counts nothing. */
  private countTurnOf({
    input,
    projectId,
  }: {
    input: LangyStartUnattendedTurnInput;
    projectId: string;
  }): () => Promise<void> {
    if (input.isExemptFromRateLimit) return async () => {};
    return () => this.members.bounds.assertUnattendedTurnWithinBounds({ projectId });
  }

  /** Both releases, asked now; a failed read answers off. The answer is the turn's one. */
  private async refuseUnlessTeamReleased({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string;
  }): Promise<AskTeam> {
    const { featureFlags, teamGate } = this.members;
    const released = await featureFlags
      .isEnabled(LANGY_TEAM_UNATTENDED_TURN_FLAG, { kind: "project", projectId, organizationId })
      .catch(() => false);
    const answer =
      released && teamGate
        ? await teamGate.askForTeam({ projectId }).catch(() => LANGY_TEAM_READ.NO_TEAM)
        : LANGY_TEAM_READ.NO_TEAM;
    if (answer !== LANGY_TEAM_READ.MEMBER) {
      throw new LangyUnattendedTurnRefusedError("langy_unattended_team_unavailable");
    }
    return () => Promise.resolve(answer);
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
    team,
  }: {
    projectId: string;
    userId: string;
    conversationId: string;
    visibility: LangyConversationVisibility;
    /** A team turn's one team answer; absent, the read asks for the person. */
    team?: AskTeam;
  }): Promise<void> {
    const { conversations } = this.members;
    const ownership = await conversations.findOwnership({ id: conversationId, projectId, userId });
    if (ownership === "archived" || ownership === "missing") {
      throw new LangyConversationGoneError(conversationId);
    }
    const current = await conversations.findByIdVisible({
      id: conversationId,
      projectId,
      userId,
      ...(team ? { team } : {}),
    });
    if (!current) throw new LangyConversationNotFoundError(conversationId);
    if (current.origin !== LANGY_CONVERSATION_ORIGIN.RUN || current.visibility !== visibility) {
      throw new LangyUnattendedTurnRefusedError("langy_unattended_not_a_run");
    }
  }
}
