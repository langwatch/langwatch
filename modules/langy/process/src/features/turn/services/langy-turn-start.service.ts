import {
  LangyAgentNotConfiguredError,
  LangyAgentUnavailableError,
  LangyConversationIdUnadoptableError,
  LangyConversationNotOwnedError,
  LangyEmptyMessageError,
  LangyIdempotencyMismatchError,
  LangyInsufficientScopeError,
  LangyModelNotConfiguredError,
  LangySessionKeyScopeError,
  LangyTurnInProgressError,
  type LangyTeamRunData,
  type LangyWorkerKeyRole,
  extractLangyTextFromParts,
} from "@langwatch/langy-contract";
import { trace } from "@opentelemetry/api";

import type { LangyTurnAdmissionClaim } from "../../../repositories/langy-turn-admission.repository.ts";
import type { LangyNewConversationScope } from "../../../rules/langy-conversation-scope.rules.ts";
import type { AskTeam } from "../../../services/langy-team-read-gate.service.ts";
import type { LangyEnsuredConversation } from "../../conversation/services/langy-conversation-lifecycle.service.ts";
import { LANGY_LAST_REPLY_SAVING, LangyEndedTurnService } from "./langy-ended-turn.service.ts";
import { LangyTurnAttemptService } from "./langy-turn-attempt.service.ts";
import { LangyTurnBaseDependenciesService } from "./langy-turn-base-dependencies.service.ts";
import { LangyTurnPreparationService } from "./langy-turn-preparation.service.ts";
import {
  type LangyCiFollowUpTurn,
  type LangyStartedTurn,
  type LangyTurnServiceDependencies,
  type StartConversationTurnInput,
} from "./langy-turn-shared.service.ts";
import { LangyTurnSharedService } from "./langy-turn-shared.service.ts";

/** The shared turn helpers. Stateless: one instance for the module. */
const LANGY_TURN_SHARED = LangyTurnSharedService.create();

type ClaimedTurn = {
  conversation: LangyEnsuredConversation;
  /** The conversation the turn asked for, when the claim resumed a receipt in another one. */
  reboundFrom: LangyEnsuredConversation | null;
  turnId: string;
  claimToken: string;
};

/** Private collaborator for admission, preparation, and fast-path dispatch. */
export class LangyTurnStartService {
  private readonly preparation: LangyTurnPreparationService;

  private readonly endedTurns: LangyEndedTurnService;

  private constructor(private readonly deps: LangyTurnServiceDependencies) {
    this.preparation = LangyTurnPreparationService.create(deps);
    this.endedTurns = LangyEndedTurnService.create({
      tokenBuffer: deps.tokenBuffer,
      ...deps.endedTurnWait,
    });
  }

  static create(deps: LangyTurnServiceDependencies): LangyTurnStartService {
    return new LangyTurnStartService(deps);
  }

  async startConversationTurn(input: StartConversationTurnInput): Promise<LangyStartedTurn> {
    const runtime = this.requireRuntime();
    const request = this.prepareRequest(input);
    const {
      speculativeConversation,
      credentials,
      resolvedModel,
      readOnly,
      keyRole,
      newConversationScope,
      team,
    } = await LangyTurnBaseDependenciesService.create().resolve({
      deps: this.deps,
      projectId: input.projectId,
      userId: request.userId,
      session: input.session,
      requestedConversationId: input.requestedConversationId,
      ...(input.adoptConversationId ? { adoptConversationId: true } : {}),
      ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}),
      ...(input.unattended ? { unattended: true } : {}),
      ...(input.ciFollowUp ? { ciFollowUpRepository: input.ciFollowUp.repositoryFullName } : {}),
      ...(input.visibility ? { visibility: input.visibility } : {}),
      ...(input.unattended?.teamActor ? { teamActor: input.unattended.teamActor.team } : {}),
    });
    const turnModel = this.requireTurnModel(input.modelOverride, resolvedModel);
    const admission = await this.claimAdmission({
      projectId: input.projectId,
      userId: request.userId,
      idempotencyKey: input.idempotencyKey,
      conversationId: speculativeConversation.id,
      turnId: request.identity.turnId,
      ...(input.queueWhenBusy ? { queueWhenBusy: true } : {}),
      ...(input.isOldestQueued ? { isOldestQueued: true } : {}),
    });
    if (admission.kind === "queued") {
      return this.queuePost({ input, request, admission });
    }
    const claimed = this.resolveAdmission({
      admission,
      projectId: input.projectId,
      userId: request.userId,
      speculativeConversation,
    });
    if ("conversationId" in claimed) {
      return claimed;
    }

    return this.runClaimedTurn({
      input,
      request,
      runtime,
      credentials,
      turnModel,
      claimed,
      readOnly,
      keyRole,
      newConversationScope,
      team,
    });
  }

  /**
   * The claim, waiting out a turn that already ended for the person but whose terminal event has
   * not released the conversation yet. A turn still replying is refused at once.
   */
  private async claimAdmission(
    claim: Parameters<LangyTurnServiceDependencies["admission"]["claim"]>[0],
  ): ReturnType<LangyTurnServiceDependencies["admission"]["claim"]> {
    const first = await this.deps.admission.claim(claim);
    if (first.kind !== "busy") return first;
    const ended = await this.endedTurns.hasEnded({
      conversationId: first.conversationId,
      turnId: first.heldTurnId,
    });
    if (!ended) return first;
    const look = await this.endedTurns.lookUntilFree<LangyTurnAdmissionClaim>(async () => {
      const again = await this.deps.admission.claim(claim);
      if (again.kind === "busy") return { kind: "held" as const };
      return { kind: "free" as const, value: again };
    });
    if (look.kind === "free") return look.value;
    this.deps.metrics.count({ outcome: "rejected" });
    throw new LangyAgentUnavailableError(LANGY_LAST_REPLY_SAVING);
  }

  /** The post waits on the server; the conversation starts it once it is its turn. */
  private async queuePost({
    input,
    request,
    admission,
  }: {
    input: StartConversationTurnInput;
    request: ReturnType<LangyTurnStartService["prepareRequest"]>;
    admission: { conversationId: string; turnId: string };
  }): Promise<LangyStartedTurn> {
    await this.deps.conversations.queueMemberMessage({
      projectId: input.projectId,
      conversationId: admission.conversationId,
      turnId: admission.turnId,
      userId: request.userId,
      messageId: request.identity.messageId,
      questionParts: request.lastUserMessage?.parts ?? [],
    });
    return { conversationId: admission.conversationId, turnId: admission.turnId, queued: true };
  }

  /** The fold still read another turn running after the claim: the post waits after all. */
  private async requeuePost({
    input,
    request,
    claimed,
  }: {
    input: StartConversationTurnInput;
    request: ReturnType<LangyTurnStartService["prepareRequest"]>;
    claimed: ClaimedTurn;
  }): Promise<LangyStartedTurn> {
    const admission = { conversationId: claimed.conversation.id, turnId: claimed.turnId };
    await this.deps.admission.requeueRequest({
      projectId: input.projectId,
      userId: request.userId,
      idempotencyKey: input.idempotencyKey,
      ...admission,
    });
    return this.queuePost({ input, request, admission });
  }

  private requireRuntime() {
    const { worker, accessStore, handoffStore } = this.deps;
    if (!worker) {
      throw new LangyAgentNotConfiguredError();
    }

    return { worker, accessStore, handoffStore };
  }

  private prepareRequest(input: StartConversationTurnInput) {
    const userId = input.session.user.id;
    const lastUserMessage = input.messages[input.messages.length - 1];
    const userText = extractLangyTextFromParts(lastUserMessage?.parts);
    if (!userText.trim()) {
      this.deps.metrics.count({ outcome: "rejected" });

      throw new LangyEmptyMessageError();
    }

    return {
      userId,
      lastUserMessage,
      userText,
      identity: LANGY_TURN_SHARED.langyTurnIdentity({
        userId,
        idempotencyKey: input.idempotencyKey,
        messages: input.messages,
        ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}),
      }),
    };
  }

  private requireTurnModel(modelOverride: string | undefined, resolvedModel: string | null) {
    const turnModel = modelOverride ?? resolvedModel;
    if (!turnModel) {
      throw new LangyModelNotConfiguredError();
    }

    return turnModel;
  }

  private resolveAdmission({
    admission,
    projectId,
    userId,
    speculativeConversation,
  }: {
    admission: Exclude<
      Awaited<ReturnType<LangyTurnServiceDependencies["admission"]["claim"]>>,
      { kind: "queued" }
    >;
    projectId: string;
    userId: string;
    speculativeConversation: ClaimedTurn["conversation"];
  }): ClaimedTurn | { conversationId: string; turnId: string } {
    if (admission.kind === "mismatch") {
      this.deps.metrics.count({ outcome: "mismatch" });

      throw new LangyIdempotencyMismatchError();
    }

    if (admission.kind === "replay") {
      this.deps.metrics.count({ outcome: "replay" });

      return { conversationId: admission.conversationId, turnId: admission.turnId };
    }

    if (admission.kind === "pending") {
      this.deps.metrics.count({ outcome: "rejected" });

      throw new LangyAgentUnavailableError(
        "This turn is already being prepared. Please retry shortly.",
      );
    }

    if (admission.kind === "busy") {
      this.deps.metrics.count({ outcome: "busy" });

      throw new LangyTurnInProgressError();
    }

    trace.getActiveSpan()?.setAttributes({
      "tenant.id": projectId,
      "langy.conversation.id": admission.conversationId,
      "langy.turn.id": admission.turnId,
      "user.id": userId,
    });

    const rebound = speculativeConversation.id !== admission.conversationId;
    return {
      conversation: rebound
        ? { id: admission.conversationId, isNew: true }
        : speculativeConversation,
      reboundFrom: rebound ? speculativeConversation : null,
      turnId: admission.turnId,
      claimToken: admission.claimToken,
    };
  }

  /**
   * A resumed receipt may only carry a new conversation's first send into another conversation
   * not written yet. The turn's team answer, key and scope were decided for a new conversation,
   * so a send from an existing one, or into one that exists (archived too), is refused.
   */
  private async refuseRebindIntoExisting({
    projectId,
    userId,
    claimed,
    team,
  }: {
    projectId: string;
    userId: string;
    claimed: ClaimedTurn;
    team: AskTeam;
  }): Promise<void> {
    if (!claimed.reboundFrom) return;
    if (!claimed.reboundFrom.isNew) throw new LangyIdempotencyMismatchError();
    // Adopting refuses an archived id rather than minting; a team one the sender left stays
    // not found, as on any send. Every other conversation that exists is a mismatch.
    const there = await this.deps.conversations
      .ensureConversation({
        projectId,
        userId,
        conversationId: claimed.conversation.id,
        adoptUnknownId: true,
        team,
      })
      .catch((error: unknown) => {
        if (
          LangyConversationIdUnadoptableError.is(error) ||
          LangyConversationNotOwnedError.is(error)
        ) {
          throw new LangyIdempotencyMismatchError();
        }
        throw error;
      });
    if (!there.isNew) throw new LangyIdempotencyMismatchError();
  }

  /**
   * The last user message with a guided kickoff's state lines settled from the stored guided
   * state, so the recorded message and the prompt agree. Other turns pass through untouched.
   */
  private async settleKickoff({
    input,
    request,
    organizationId,
  }: {
    input: StartConversationTurnInput;
    request: ReturnType<LangyTurnStartService["prepareRequest"]>;
    organizationId: string;
  }) {
    const { lastUserMessage } = request;
    if (!this.deps.guidedKickoff || lastUserMessage?.role !== "user") {
      return { messages: input.messages, lastUserMessage, userText: request.userText };
    }
    const parts = await this.deps.guidedKickoff.settle({
      parts: lastUserMessage.parts,
      organizationId,
      userId: request.userId,
    });
    const settledMessage = { ...lastUserMessage, parts };

    return {
      messages: [...input.messages.slice(0, -1), settledMessage],
      lastUserMessage: settledMessage,
      userText: extractLangyTextFromParts(parts),
    };
  }

  private async runClaimedTurn({
    input,
    request,
    runtime,
    credentials,
    turnModel,
    claimed,
    readOnly,
    keyRole,
    newConversationScope,
    team,
  }: {
    input: StartConversationTurnInput;
    request: ReturnType<LangyTurnStartService["prepareRequest"]>;
    runtime: ReturnType<LangyTurnStartService["requireRuntime"]>;
    credentials: Awaited<ReturnType<LangyTurnBaseDependenciesService["resolve"]>>["credentials"];
    turnModel: string;
    claimed: ClaimedTurn;
    readOnly: boolean;
    keyRole: LangyWorkerKeyRole;
    newConversationScope: LangyNewConversationScope | undefined;
    team: AskTeam;
  }): Promise<LangyStartedTurn> {
    const attempt = LangyTurnAttemptService.create(
      {
        projectId: input.projectId,
        userId: request.userId,
        idempotencyKey: input.idempotencyKey,
        conversationId: claimed.conversation.id,
        turnId: claimed.turnId,
        claimToken: claimed.claimToken,
      },
      this.deps,
    );
    try {
      await this.refuseRebindIntoExisting({
        projectId: input.projectId,
        userId: request.userId,
        claimed,
        team,
      });
      // After the claim: a replay answered above, so the same turn asked again counts nothing.
      await input.unattended?.countTurn();
      await input.ciFollowUp?.countTurn();
      const settled = await this.settleKickoff({
        input,
        request,
        organizationId: credentials.organizationId,
      });
      return await this.preparation.prepareAndDispatch({
        projectId: input.projectId,
        userId: request.userId,
        session: input.session,
        messages: settled.messages,
        lastUserMessage: settled.lastUserMessage,
        userText: settled.userText,
        identity: request.identity,
        isRetry: input.isRetry,
        turnContext: input.turnContext,
        readOnly,
        keyRole,
        ...(input.unattended
          ? {
              unattended: input.unattended,
              holdKey: LANGY_TURN_SHARED.heldKeyName({
                userId: request.userId,
                idempotencyKey: input.idempotencyKey,
              }),
            }
          : {}),
        ...(input.ciFollowUp ? { ciFollowUp: ciFollowUpRecordOf(input.ciFollowUp) } : {}),
        ...teamRunOf(input),
        ...runtime,
        credentials,
        turnModel,
        conversation: claimed.conversation,
        ...(newConversationScope ? { newConversationScope } : {}),
        team,
        turnId: claimed.turnId,
        attempt,
      });
    } catch (error) {
      this.deps.metrics.count({
        outcome: turnStartFailureOutcomeOf(error),
      });
      await attempt.abort();
      if (input.queueWhenBusy && error instanceof LangyTurnInProgressError) {
        return this.requeuePost({ input, request, claimed });
      }
      if (error instanceof LangySessionKeyScopeError) {
        throw new LangyInsufficientScopeError(error.message);
      }

      throw error;
    }
  }
}

/** What the recorded user message keeps of a CI follow-up: the pull request commit, no callback. */
function ciFollowUpRecordOf({ repositoryFullName, prNumber, headSha }: LangyCiFollowUpTurn) {
  return { repositoryFullName, prNumber, headSha };
}

function turnStartFailureOutcomeOf(error: unknown) {
  if (error instanceof LangyTurnInProgressError) return "busy";
  return error instanceof LangyAgentUnavailableError ? "rejected" : "failed";
}

/** What a team turn no person started records on its accepted event, so its caller links back. */
function teamRunOf(input: StartConversationTurnInput): { teamRun?: LangyTeamRunData } {
  const teamActor = input.unattended?.teamActor;
  if (!teamActor) return {};
  const { costAttribution, source } = teamActor;
  return {
    teamRun: {
      idempotencyKey: input.idempotencyKey,
      ...(costAttribution ? { costAttribution } : {}),
      ...(source ? { source } : {}),
    },
  };
}
