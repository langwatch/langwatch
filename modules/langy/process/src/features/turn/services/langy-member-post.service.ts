/**
 * A post another module makes as the person who acted (ADR-232 decision 9), such as an insight
 * card's Fix it. Who may write is asked live; a busy conversation queues the post on the server
 * once its release flag is on. Spec: modules/langy/specs/langy-post-as-member.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  LangyConversationGoneError,
  LangyConversationNotFoundError,
  type LangyPostAsMemberInput,
  type LangyPostAsMemberResult,
  type LangyStartConversationTurnInput,
} from "@langwatch/langy-contract";

import type { LangyConversationOwnership } from "../../../rules/langy-conversation-scope.rules.ts";
import {
  type AskTeam,
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import { type LangyStartedTurn, LangyTurnSharedService } from "./langy-turn-shared.service.ts";
import type { LangyTurnsBoundsService } from "./langy-turns-bounds.service.ts";

const LANGY_TURN_SHARED = LangyTurnSharedService.create();

/** Writing `queued`/`dropped` waits for this: older pods refuse a turn status they do not know. */
export const LANGY_MEMBER_POST_FLAG = "release_langy_member_post_enabled" as const;

type LangyMemberPostMembers = Readonly<{
  langy: {
    findOwnership(input: {
      id: string;
      projectId: string;
      userId: string;
    }): Promise<LangyConversationOwnership>;
    startMemberPost(
      input: LangyStartConversationTurnInput & { queueWhenBusy?: boolean },
    ): Promise<LangyStartedTurn>;
  };
  /** Release, then live membership (ADR-232 decision 6); absent, team Langy is off. */
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
  bounds: Pick<LangyTurnsBoundsService, "assertTurnWithinBounds">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
}>;

export class LangyMemberPostService {
  static create(members: LangyMemberPostMembers): LangyMemberPostService {
    return new LangyMemberPostService(members);
  }

  private constructor(private readonly members: LangyMemberPostMembers) {}

  async post(input: LangyPostAsMemberInput): Promise<LangyPostAsMemberResult> {
    const { projectId, conversationId, session, text, idempotencyKey } = input;
    const userId = session.user.id;
    const team = LangyTeamReadGateService.askOnce({
      gate: this.members.teamGate,
      projectId,
      userId,
    });
    const ownership = await this.members.langy.findOwnership({
      id: conversationId,
      projectId,
      userId,
    });
    await this.refuseUnlessWritable({ ownership, conversationId, team });
    const canQueue = await this.isQueueReleased({ team, projectId, userId });
    await this.members.bounds.assertTurnWithinBounds({ projectId });
    const started = await this.members.langy.startMemberPost({
      projectId,
      idempotencyKey,
      session,
      requestedConversationId: conversationId,
      messages: LANGY_TURN_SHARED.memberPostMessages(text),
      isRetry: false,
      turnContext: {},
      ...(canQueue ? { queueWhenBusy: true } : {}),
    });
    return { status: started.queued ? "queued" : "started", turnId: started.turnId };
  }

  /**
   * Gone is said only of an archived or missing conversation, so a caller starts anew. Anything
   * else the poster may not write in answers as a conversation that does not exist.
   */
  private async refuseUnlessWritable({
    ownership,
    conversationId,
    team,
  }: {
    ownership: LangyConversationOwnership;
    conversationId: string;
    team: AskTeam;
  }): Promise<void> {
    if (ownership === "archived" || ownership === "missing") {
      throw new LangyConversationGoneError(conversationId);
    }
    if (ownership === "owned") return;
    if (ownership === "other") throw new LangyConversationNotFoundError(conversationId);
    const answer = await team().catch(() => null);
    if (answer !== LANGY_TEAM_READ.MEMBER) throw new LangyConversationNotFoundError(conversationId);
  }

  /** Queueing needs team Langy and its own release; off or unreadable, busy still refuses. */
  private async isQueueReleased({
    team,
    projectId,
    userId,
  }: {
    team: AskTeam;
    projectId: string;
    userId: string;
  }): Promise<boolean> {
    const answer = await team().catch(() => LANGY_TEAM_READ.NO_TEAM);
    if (answer === LANGY_TEAM_READ.NO_TEAM) return false;
    return this.members.featureFlags
      .isEnabled(LANGY_MEMBER_POST_FLAG, { kind: "project", projectId, userId })
      .catch(() => false);
  }
}
