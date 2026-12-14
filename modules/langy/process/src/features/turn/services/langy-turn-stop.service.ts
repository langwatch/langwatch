import {
  LANGY_CONVERSATION_VISIBILITY,
  LangyConversationNotFoundError,
  LangyConversationNotOwnedError,
  LangyTurnNotStoppableError,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import {
  type AskTeam,
  LANGY_TEAM_READ,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import { type LangyTurnServiceDependencies } from "./langy-turn-shared.service.ts";
import { LangyTurnSharedService } from "./langy-turn-shared.service.ts";

const logger = createLogger("langwatch:langy:turn-stop-service");

/** Matches the worker cancel's cap, so a stalled Redis cannot hold Stop's answer. */
const LOCAL_WORK_CANCEL_TIMEOUT_MS = 3_000;

/** The shared turn helpers. Stateless: one instance for the module. */
const LANGY_TURN_SHARED = LangyTurnSharedService.create();

/** Private control collaborator for the durable Stop workflow. */
export class LangyTurnStopService {
  private constructor(private readonly deps: LangyTurnServiceDependencies) {}

  static create(deps: LangyTurnServiceDependencies): LangyTurnStopService {
    return new LangyTurnStopService(deps);
  }

  async stopTurn({
    projectId,
    conversationId,
    turnId,
    userId,
  }: {
    projectId: string;
    conversationId: string;
    turnId: string;
    userId: string;
  }): Promise<void> {
    const { tokenBuffer, worker, conversations, accessStore, localWork } = this.deps;
    const team = LangyTeamReadGateService.askOnce({ gate: this.deps.teamGate, projectId, userId });
    const isActor = await accessStore.isTurnActor({
      projectId,
      conversationId,
      turnId,
      userId,
    });
    const context = { projectId, conversationId, turnId };
    // A send's own check, which refuses anything but a member as not found; the turn's author is
    // refused only once confirmed off the team (ADR-232 decision 9).
    await conversations.ensureConversation({
      projectId,
      userId,
      conversationId,
      team: isActor ? this.authorTeam({ team, context }) : team,
    });
    if (!isActor) {
      const conversation = await conversations.findByIdVisible({
        id: conversationId,
        projectId,
        userId,
        team,
      });
      // An id the caller cannot see reads as missing, as a team refusal does; another person's
      // private conversation was already refused as not owned.
      if (!conversation) throw new LangyConversationNotFoundError(conversationId);
      const isTeam = conversation.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
      if (!conversation.isOwn && !isTeam) {
        throw new LangyConversationNotOwnedError(conversationId);
      }

      if (conversation.currentTurnId !== turnId) {
        throw new LangyTurnNotStoppableError(turnId);
      }
    }

    // Before the terminal, so a dispatch racing this stop reads the marker
    // rather than the handoff alone: a turn can be admitted (and its handoff
    // stashed) seconds before any worker runs it, and the outbox re-drives that
    // handoff on its own schedule. Best-effort — the durable terminal below is
    // what makes the stop true, and a Redis blip may not hold it up.
    await this.deps.handoffStore.markStopped({ conversationId, turnId }).catch((error: unknown) => {
      logger.warn(
        { error, projectId, conversationId, turnId },
        "could not record the langy stop marker; a redrive may still dispatch this turn",
      );
    });

    const partialText = await LANGY_TURN_SHARED.reconstructPartialAnswer(tokenBuffer, {
      conversationId,
      turnId,
    });
    await conversations.finalizeTurn({
      projectId,
      conversationId,
      turnId,
      parts: this.deps.finalParts.build({ text: partialText }),
      outcome: "stopped",
    });
    // Best-effort, after the terminal. The worker's abort only ends its own polling: the card
    // and the command the turn left on the developer's machine end here (ADR-129).
    const settled = await Promise.allSettled([
      tokenBuffer.markEnd({ conversationId, turnId }),
      worker?.cancel({ conversationId, turnId, projectId }) ?? Promise.resolve(),
      this.capLocalWorkCancel({
        cancel: localWork.cancelTurn({ conversationId, turnId }),
        context: { projectId, conversationId, turnId },
      }),
    ]);
    for (const outcome of settled) {
      if (outcome.status !== "rejected") continue;
      logger.warn(
        { error: outcome.reason, projectId, conversationId, turnId },
        "part of the langy stop failed after the stopped terminal was recorded",
      );
    }
  }

  /** The author's team answer: team Langy off or a failed check still lets them stop. */
  private authorTeam({
    team,
    context,
  }: {
    team: AskTeam;
    context: { projectId: string; conversationId: string; turnId: string };
  }): AskTeam {
    return async () => {
      const answer = await team().catch((error: unknown) => {
        logger.warn({ ...context, error }, "team gate failed; letting the turn's author stop it");
        return LANGY_TEAM_READ.MEMBER;
      });
      return answer === LANGY_TEAM_READ.NOT_MEMBER ? answer : LANGY_TEAM_READ.MEMBER;
    };
  }

  /** Lets Stop answer when the local-work cancel stalls; the cancel itself keeps running. */
  private async capLocalWorkCancel({
    cancel,
    context,
  }: {
    cancel: Promise<unknown>;
    context: { projectId: string; conversationId: string; turnId: string };
  }): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const capped = new Promise<"timed-out">((resolve) => {
      timer = setTimeout(() => resolve("timed-out"), LOCAL_WORK_CANCEL_TIMEOUT_MS);
    });
    try {
      if ((await Promise.race([cancel, capped])) === "timed-out") {
        logger.warn(
          { ...context, timeoutMs: LOCAL_WORK_CANCEL_TIMEOUT_MS },
          "ending the turn's local work timed out; answering the stop anyway",
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
