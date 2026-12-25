import {
  LANGY_WORKER_KEY_ROLE,
  LangyDispatchRejectedError,
  LangyTurnErrors,
  LangyTurnDispatchRetry,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import { type LangyWorker } from "../../channels/langy-worker.channel.ts";
import type { LangyIntentEffects } from "../../eventing/langy-conversation.intent.ts";
import type { LangyFailTurnCommand } from "../../eventing/langy-conversation.subscriber.ts";
import { langyDispatchIntentOf } from "../../rules/langy-worker-runtime.rules.ts";
import type { LangyTitleGenerator } from "../../services/langy-title-generator.service.ts";
import type { LangyTurnHandoff } from "../langy-live-turn.repository.ts";
import type { LangyTurnHandoffRedisRepository } from "./redis.langy-turn-handoff.repository.ts";

const logger = createLogger("langwatch:langy:process-effects");

/**
 * Slack the outbox lease MUST keep on top of the slowest in-flight effect: a handoff read plus the
 * transactional commit that retires the message.
 */

interface CreateLangyEffectRepositoryOptions {
  handoffStore: Pick<LangyTurnHandoffRedisRepository, "read" | "stash" | "isStopped">;
  worker: LangyWorker;
  mintSessionKey: (args: {
    userId: string;
    projectId: string;
    organizationId: string;
    conversation: { id: string; turnId: string };
    ceiling?: "unattended";
    requestingApiKeyId?: string;
  }) => Promise<{ token: string; apiKeyId: string }>;
  revokeSessionKey: (args: { apiKeyId: string; projectId: string }) => Promise<void>;
  /** Whether the key is known to be revoked or expired; a key with no row yet is not. */
  isSessionKeyRetired: (args: { apiKeyId: string }) => Promise<boolean>;
  /** Terminalizes a permanently rejected turn — same port liveness uses. */
  failTurn: LangyFailTurnCommand;
  /** Client-visible error frame for the stream tail. Best-effort. */
  markError: (params: {
    conversationId: string;
    turnId: string;
    error: ReturnType<typeof LangyTurnErrors.serialize>;
  }) => Promise<void>;
  titleGenerator: LangyTitleGenerator;
  saveTitle: (params: {
    projectId: string;
    conversationId: string;
    turnId: string;
    title: string;
    model: string;
  }) => Promise<void>;
}

function assertHandoffIdentity(params: {
  handoff: LangyTurnHandoff;
  projectId: string;
  conversationId: string;
  turnId: string;
}): void {
  const { handoff, projectId, conversationId, turnId } = params;
  if (
    handoff.projectId !== projectId ||
    handoff.conversationId !== conversationId ||
    handoff.turnId !== turnId
  ) {
    throw new Error(
      `Langy turn handoff identity mismatch for ${projectId}/${conversationId}/${turnId}`,
    );
  }
}

type TurnRef = { projectId: string; conversationId: string; turnId: string };
type DispatchIntent = "create" | "revive" | "continue";

/**
 * One turn's worker dispatch from the process outbox. It peeks rather than consumes the handoff,
 * so an outbox failure can retry the same short-lived handoff until its normal TTL expires.
 */
class LangyTurnDispatchEffect {
  constructor(private readonly deps: CreateLangyEffectRepositoryOptions) {}

  readonly dispatchTurn = async (turn: TurnRef): Promise<void> => {
    const handoff = await this.liveHandoff(turn);
    if (!handoff) return;
    let current = (await this.hasRetiredKey({ turn, handoff }))
      ? await this.recoverCredentials({ turn, handoff })
      : handoff;
    let intent = langyDispatchIntentOf({
      resumable: Boolean(current.resumeToken),
      hasApiKey: Boolean(current.credentials.langwatchApiKey),
    });
    let outcome = await this.dispatch({ turn, handoff: current, intent });

    // A probe hit is only a latency hint: the worker may die before this durable effect reaches
    // it. The key is recovered once from the actor and persisted into the retryable handoff.
    // A team turn never probes and its handoff carries the team key, so it never lands here.
    if (outcome === "credentialsRequired" && !current.credentials.langwatchApiKey) {
      current = await this.recoverCredentials({ turn, handoff: current });
      intent = current.resumeToken ? "revive" : "create";
      outcome = await this.dispatch({ turn, handoff: current, intent });
    }
    if (outcome === "accepted") {
      if (intent === "revive") await this.markCheckpointTaken({ turn, handoff: current });
      return;
    }
    if (outcome === "rejected") return this.terminalize(turn);
    throw new LangyTurnDispatchRetry(
      `langy dispatch not accepted (${outcome}) for turn ${turn.turnId}`,
    );
  };

  /**
   * The handoff to dispatch, or none. Missing/expired is not recoverable by retrying this intent
   * (the heartbeat-aware liveness subscriber terminalizes an abandoned turn), and a turn stopped or
   * finished already has its terminal on the record: dispatching would run it again for nothing.
   */
  private async liveHandoff(turn: TurnRef): Promise<LangyTurnHandoff | undefined> {
    const { projectId, conversationId, turnId } = turn;
    const lookup = await this.deps.handoffStore.read({ conversationId, turnId });
    if (lookup.kind === "miss") {
      logger.warn(turn, "No Langy turn handoff found; leaving recovery to liveness");
      return undefined;
    }
    assertHandoffIdentity({ handoff: lookup.handoff, projectId, conversationId, turnId });
    if (await this.deps.handoffStore.isStopped({ conversationId, turnId })) {
      logger.info(
        turn,
        "langy turn was stopped or finished before dispatch; not starting the work",
      );
      return undefined;
    }
    return lookup.handoff;
  }

  /**
   * An exiting worker revokes the key a stashed handoff may still carry. Only a key known to be
   * retired counts: a failed read keeps the key, so it neither re-mints nor drops the turn.
   */
  private async hasRetiredKey({
    turn,
    handoff,
  }: {
    turn: TurnRef;
    handoff: LangyTurnHandoff;
  }): Promise<boolean> {
    const { langwatchApiKey, langwatchApiKeyId, langwatchKeyRole } = handoff.credentials;
    // A team turn's key is never replaced by a person's.
    if (langwatchKeyRole === LANGY_WORKER_KEY_ROLE.TEAM) return false;
    if (!langwatchApiKey || !langwatchApiKeyId) return false;
    try {
      return await this.deps.isSessionKeyRetired({ apiKeyId: langwatchApiKeyId });
    } catch (error) {
      logger.warn({ error, ...turn }, "could not check the Langy session key; dispatching with it");
      return false;
    }
  }

  /** The seed rides a re-drive too: a fresh session must still get the conversation so far. */
  private dispatch({
    turn,
    handoff,
    intent,
  }: {
    turn: TurnRef;
    handoff: LangyTurnHandoff;
    intent: DispatchIntent;
  }) {
    return this.deps.worker.dispatch({
      intent,
      ...turn,
      userId: handoff.actorUserId,
      runToken: handoff.runToken,
      prompt: handoff.prompt,
      system: handoff.system,
      ...(handoff.historySeed ? { historySeed: handoff.historySeed } : {}),
      credentials: handoff.credentials,
      ...(handoff.modelOverride ? { modelOverride: handoff.modelOverride } : {}),
      ...(handoff.resumeToken ? { resumeToken: handoff.resumeToken } : {}),
      ...(handoff.imageRefs?.length ? { imageRefs: handoff.imageRefs } : {}),
    });
  }

  /**
   * Mints a key for the actor and stashes it into the handoff, so later outbox or liveness
   * deliveries reuse it rather than minting on every retry; a key it cannot stash is revoked.
   */
  private async recoverCredentials({
    turn,
    handoff,
  }: {
    turn: TurnRef;
    handoff: LangyTurnHandoff;
  }): Promise<LangyTurnHandoff> {
    const minted = await this.deps.mintSessionKey({
      userId: handoff.actorUserId,
      projectId: turn.projectId,
      organizationId: handoff.credentials.organizationId,
      conversation: { id: turn.conversationId, turnId: turn.turnId },
      // A read-only turn recovers under the unattended ceiling it ran under, never `full`.
      ...(handoff.credentials.langwatchKeyRole === LANGY_WORKER_KEY_ROLE.READ_ONLY
        ? { ceiling: "unattended" as const }
        : {}),
      // Absent for a turn started in the app, and in a handoff stashed before the field existed.
      ...(handoff.credentials.startedByApiKeyId
        ? { requestingApiKeyId: handoff.credentials.startedByApiKeyId }
        : {}),
    });
    const recovered = {
      ...handoff,
      credentials: {
        ...handoff.credentials,
        langwatchApiKey: minted.token,
        langwatchApiKeyId: minted.apiKeyId,
      },
    };
    try {
      await this.deps.handoffStore.stash(recovered);
    } catch (error) {
      await this.deps
        .revokeSessionKey({ apiKeyId: minted.apiKeyId, projectId: turn.projectId })
        .catch((revokeError: unknown) =>
          logger.warn({ revokeError, ...turn }, "failed to revoke unstashed Langy recovery key"),
        );
      throw error;
    }
    return recovered;
  }

  /**
   * A worker took the checkpoint, so the handoff drops it: a later stall is settled as any other
   * turn's (held, undelivered or stopped), never revived or resumed from it a second time.
   */
  private async markCheckpointTaken({
    turn,
    handoff,
  }: {
    turn: TurnRef;
    handoff: LangyTurnHandoff;
  }): Promise<void> {
    const { resumeToken: _token, resumeParkedAt: _parkedAt, ...taken } = handoff;
    // A failed write throws, so the outbox retries: the worker answers the same turn as handled.
    await this.deps.handoffStore.stash(taken);
    logger.info(turn, "a worker took the Langy checkpoint");
  }

  /**
   * A permanent rejection poisons the outbox if it may retry — the agent answers the same 4xx
   * forever and every later turn queues behind it — so the turn is durably failed instead.
   */
  private async terminalize(turn: TurnRef): Promise<void> {
    logger.warn(turn, "langy dispatch permanently rejected; terminalizing the turn");
    const error = LangyTurnErrors.serialize(new LangyDispatchRejectedError());
    const { conversationId, turnId } = turn;
    await this.deps.markError({ conversationId, turnId, error }).catch(() => undefined);
    await this.deps.failTurn.failTurn({ ...turn, error });
  }
}

/**
 * Live effect adapters for process-outbox delivery. The dispatcher owns the consumer span and
 * retry attempt; the worker and title generator own their downstream spans.
 */
export class RedisLangyEffectRepository {
  static create(deps: CreateLangyEffectRepositoryOptions): LangyIntentEffects {
    return {
      workerDispatch: new LangyTurnDispatchEffect(deps),
      titleGeneration: {
        async generateTitle({ projectId, conversationId, turnId }): Promise<void> {
          const generated = await deps.titleGenerator({ projectId, conversationId });
          if (generated.outcome === "unchanged") return;
          await deps.saveTitle({
            projectId,
            conversationId,
            turnId,
            title: generated.title,
            model: generated.model,
          });
        },
      },
    };
  }
}
