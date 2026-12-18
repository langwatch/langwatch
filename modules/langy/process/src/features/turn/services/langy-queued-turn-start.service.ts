/**
 * Starts the oldest queued post as its author when the conversation asks (ADR-232 decision 9).
 * Membership is asked again now: an author who may no longer write drops the post instead.
 * Spec: modules/langy/specs/langy-post-as-member.feature
 */
import {
  extractLangyTextFromParts,
  type LangyCredentialSession,
  LangyConversationNotFoundError,
  type LangyConversationTurnData,
  type LangyQueuedMessageDroppedEventData,
  type LangyStartConversationTurnInput,
} from "@langwatch/langy-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { LangyTurnAdmissionRepository } from "../../../repositories/langy-turn-admission.repository.ts";
import type { LangyConversationOwnership } from "../../../rules/langy-conversation-scope.rules.ts";
import {
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import { type LangyStartedTurn, LangyTurnSharedService } from "./langy-turn-shared.service.ts";

const LANGY_TURN_SHARED = LangyTurnSharedService.create();

type DropReason = LangyQueuedMessageDroppedEventData["reason"];

type QueuedTurn = { projectId: string; conversationId: string; turnId: string; userId: string };

type Verdict =
  | { kind: "start"; session: LangyCredentialSession }
  | { kind: "drop"; reason: DropReason };

type LangyQueuedTurnStartMembers = Readonly<{
  langy: {
    findOwnership(input: {
      id: string;
      projectId: string;
      userId: string;
    }): Promise<LangyConversationOwnership>;
    findTurn(input: QueuedTurn): Promise<LangyConversationTurnData[]>;
    startMemberPost(
      input: LangyStartConversationTurnInput & {
        queueWhenBusy?: boolean;
        isOldestQueued?: boolean;
      },
    ): Promise<LangyStartedTurn>;
    dropQueuedMessage(input: QueuedTurn & { reason: DropReason }): Promise<void>;
  };
  admission: Pick<LangyTurnAdmissionRepository, "findQueuedRequests" | "dropQueuedRequest">;
  users: Pick<UserApi, "findById">;
  teamGate: Pick<LangyTeamReadGateService, "ask"> | null;
}>;

/** A queued turn that cannot start yet: the outbox retries it, and the next end of turn asks. */
function notStarted(turnId: string, reason: string): Error {
  return new Error(`Queued Langy turn ${turnId} did not start: ${reason}`);
}

export class LangyQueuedTurnStartService {
  static create(members: LangyQueuedTurnStartMembers): LangyQueuedTurnStartService {
    return new LangyQueuedTurnStartService(members);
  }

  private constructor(private readonly members: LangyQueuedTurnStartMembers) {}

  async startQueuedTurn(queued: QueuedTurn): Promise<void> {
    const [request] = await this.members.admission.findQueuedRequests(queued);
    // Already taken up by a replay of the same post, or dropped: nothing waits any more.
    if (!request) return;
    const verdict = await this.verdictOf(queued);
    if (verdict.kind === "drop") return this.drop({ ...queued, reason: verdict.reason });
    const [turn] = await this.members.langy.findTurn(queued);
    if (!turn) throw notStarted(queued.turnId, "not folded yet");
    try {
      const started = await this.members.langy.startMemberPost({
        projectId: queued.projectId,
        idempotencyKey: request.idempotencyKey,
        session: verdict.session,
        requestedConversationId: queued.conversationId,
        messages: LANGY_TURN_SHARED.memberPostMessages(
          extractLangyTextFromParts(turn.QuestionParts),
        ),
        isRetry: false,
        turnContext: {},
        queueWhenBusy: true,
        isOldestQueued: true,
      });
      if (started.queued) throw notStarted(queued.turnId, "still busy");
    } catch (error) {
      // The membership the turn asks again said no in the meantime: the author has left.
      if (!LangyConversationNotFoundError.is(error)) throw error;
      await this.drop({ ...queued, reason: "author_left" });
    }
  }

  /**
   * Whether the author may still write here, as they are now. A failed membership answer throws,
   * so the start is retried rather than a person's post dropped on a blip.
   */
  private async verdictOf(queued: QueuedTurn): Promise<Verdict> {
    const { projectId, conversationId, userId } = queued;
    const user = await this.members.users.findById({ id: userId });
    if (!user || user.deactivatedAt !== null) return { kind: "drop", reason: "author_left" };
    const start: Verdict = {
      kind: "start",
      session: { user: { id: user.id, name: user.name, email: user.email } },
    };
    const ownership = await this.members.langy.findOwnership({
      id: conversationId,
      projectId,
      userId,
    });
    if (ownership === "archived" || ownership === "missing") {
      return { kind: "drop", reason: "conversation_closed" };
    }
    if (ownership === "owned") return start;
    if (ownership === "other") return { kind: "drop", reason: "author_left" };
    const answer = await LangyTeamReadGateService.answerOf({
      gate: this.members.teamGate,
      projectId,
      userId,
    });
    return answer === LANGY_TEAM_READ.MEMBER ? start : { kind: "drop", reason: "author_left" };
  }

  private async drop(dropped: QueuedTurn & { reason: DropReason }): Promise<void> {
    await this.members.admission.dropQueuedRequest(dropped);
    await this.members.langy.dropQueuedMessage(dropped);
  }
}
