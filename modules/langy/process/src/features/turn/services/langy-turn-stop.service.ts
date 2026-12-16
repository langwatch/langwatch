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
  type LangyTeamReadAnswer,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import { type LangyTurnServiceDependencies } from "./langy-turn-shared.service.ts";
import { LangyTurnSharedService } from "./langy-turn-shared.service.ts";

const logger = createLogger("langwatch:langy:turn-stop-service");

/** Matches the worker cancel's cap, so a stalled Redis cannot hold Stop's answer. */
const LOCAL_WORK_CANCEL_TIMEOUT_MS = 3_000;

/** The same cap on the team gate, so a stalled membership check cannot hold Stop's answer. */
const TEAM_GATE_TIMEOUT_MS = 3_000;

const TIMED_OUT = "timed-out";

type StopContext = { projectId: string; conversationId: string; turnId: string };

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
    const { tokenBuffer, worker, conversations, localWork } = this.deps;
    const context = { projectId, conversationId, turnId };
    await this.assertMayStop({ ...context, userId });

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
        context,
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

  /**
   * Refuses a caller who may not stop this turn, as for a missing conversation, and a turn not in
   * flight; the turn's author passes unless confirmed off the team.
   */
  private async assertMayStop({
    projectId,
    conversationId,
    turnId,
    userId,
  }: StopContext & { userId: string }): Promise<void> {
    const { conversations, accessStore } = this.deps;
    const context = { projectId, conversationId, turnId };
    const team = this.capTeam({
      team: LangyTeamReadGateService.askOnce({ gate: this.deps.teamGate, projectId, userId }),
      context,
    });
    // The sender record, not the stream's: it outlives a card's wait, which a turn can sit in.
    const sender = await accessStore.findTurnSender({ projectId, conversationId, turnId });
    const isActor = sender === userId;
    // A send's own check, which refuses anything but a member as not found; the turn's author is
    // refused only once confirmed off the team (ADR-232 decision 9).
    await conversations
      .ensureConversation({
        projectId,
        userId,
        conversationId,
        team: isActor ? this.authorTeam({ team, context }) : team,
      })
      .catch((error: unknown) => {
        // Someone else's private conversation reads as missing too: a stop never tells which exist.
        if (LangyConversationNotOwnedError.is(error)) {
          throw new LangyConversationNotFoundError(conversationId);
        }
        throw error;
      });
    if (!isActor) {
      const conversation = await conversations.findByIdVisible({
        id: conversationId,
        projectId,
        userId,
        team,
      });
      // An id the caller cannot see, or may not control, reads as missing, as a team refusal does.
      const isTeam = conversation?.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
      if (!conversation || (!conversation.isOwn && !isTeam)) {
        throw new LangyConversationNotFoundError(conversationId);
      }

      if (conversation.currentTurnId !== turnId) {
        throw new LangyTurnNotStoppableError(turnId);
      }
    }
  }

  /** The author's team answer: team Langy off or a failed or timed-out check lets them stop. */
  private authorTeam({ team, context }: { team: AskTeam; context: StopContext }): AskTeam {
    return async () => {
      const answer = await team().catch((error: unknown) => {
        logger.warn({ ...context, error }, "team gate failed; letting the turn's author stop it");
        return LANGY_TEAM_READ.MEMBER;
      });
      return answer === LANGY_TEAM_READ.NOT_MEMBER ? answer : LANGY_TEAM_READ.MEMBER;
    };
  }

  /** The team answer, failing as a broken gate would once the cap passes; asked at most once. */
  private capTeam({ team, context }: { team: AskTeam; context: StopContext }): AskTeam {
    let answer: Promise<LangyTeamReadAnswer> | null = null;
    return () =>
      (answer ??= this.withinCap({ work: team(), timeoutMs: TEAM_GATE_TIMEOUT_MS }).then(
        (settled) => {
          if (settled !== TIMED_OUT) return settled;
          logger.warn({ ...context, timeoutMs: TEAM_GATE_TIMEOUT_MS }, "team gate timed out");
          throw new Error("the team gate did not answer in time");
        },
      ));
  }

  /** Lets Stop answer when the local-work cancel stalls; the cancel itself keeps running. */
  private async capLocalWorkCancel({
    cancel,
    context,
  }: {
    cancel: Promise<unknown>;
    context: StopContext;
  }): Promise<void> {
    const settled = await this.withinCap({ work: cancel, timeoutMs: LOCAL_WORK_CANCEL_TIMEOUT_MS });
    if (settled === TIMED_OUT) {
      logger.warn(
        { ...context, timeoutMs: LOCAL_WORK_CANCEL_TIMEOUT_MS },
        "ending the turn's local work timed out; answering the stop anyway",
      );
    }
  }

  /** The work's answer, or `TIMED_OUT` once the cap passes; the work itself keeps running. */
  private async withinCap<T>({
    work,
    timeoutMs,
  }: {
    work: Promise<T>;
    timeoutMs: number;
  }): Promise<T | typeof TIMED_OUT> {
    let timer: NodeJS.Timeout | undefined;
    const capped = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
    });
    try {
      return await Promise.race([work, capped]);
    } finally {
      clearTimeout(timer);
    }
  }
}
