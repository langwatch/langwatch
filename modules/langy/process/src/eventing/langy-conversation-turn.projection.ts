import {
  type StateProjectionStore,
  AbstractFoldProjection,
  type FoldEventHandlers,
} from "@langwatch/eventing";
import {
  foldLangyConversationTurn,
  initLangyConversationTurnState,
  LANGY_CONVERSATION_PROJECTION_VERSIONS,
  type LangyConversationTurnData,
  makeConversationTurnKey,
  type LangyConversationTurnFoldState,
} from "@langwatch/langy-contract";

import type {
  LangyAgentRespondedEvent,
  LangyAgentResponseFailedEvent,
  LangyAgentTurnAcceptedEvent,
  LangyMemberMessageQueuedEvent,
  LangyPlanUpdatedEvent,
  LangyQueuedMessageDroppedEvent,
  LangyToolCallFailedEvent,
  LangyToolCallInitiatedEvent,
  LangyToolCallSucceededEvent,
  LangyTurnCostRecordedEvent,
  LangyUserWaitEndedEvent,
  LangyUserWaitStartedEvent,
} from "./langy-conversation-state.projection.ts";
import {
  LangyAgentRespondedEventSchema,
  LangyAgentResponseFailedEventSchema,
  LangyAgentTurnAcceptedEventSchema,
  LangyMemberMessageQueuedEventSchema,
  LangyPlanUpdatedEventSchema,
  LangyQueuedMessageDroppedEventSchema,
  LangyToolCallFailedEventSchema,
  LangyToolCallInitiatedEventSchema,
  LangyToolCallSucceededEventSchema,
  LangyTurnCostRecordedEventSchema,
  LangyUserWaitEndedEventSchema,
  LangyUserWaitStartedEventSchema,
} from "./langy-conversation-state.projection.ts";

const langyConversationTurnEvents = [
  LangyAgentTurnAcceptedEventSchema,
  LangyToolCallInitiatedEventSchema,
  LangyToolCallSucceededEventSchema,
  LangyToolCallFailedEventSchema,
  LangyPlanUpdatedEventSchema,
  LangyAgentResponseFailedEventSchema,
  LangyAgentRespondedEventSchema,
  LangyUserWaitStartedEventSchema,
  LangyUserWaitEndedEventSchema,
  LangyMemberMessageQueuedEventSchema,
  LangyQueuedMessageDroppedEventSchema,
  LangyTurnCostRecordedEventSchema,
] as const;

/**
 * Per-turn fold projection. `key` partitions the conversation's stream by turn, so each turn
 * accretes into its own document.
 * contract's `foldLangyConversationTurn` (ADR-059): the SAME reducer
 */
export class LangyConversationTurnFoldProjection
  extends AbstractFoldProjection<
    LangyConversationTurnData,
    typeof langyConversationTurnEvents,
    "CreatedAt",
    "UpdatedAt",
    "LastEventOccurredAt",
    StateProjectionStore<LangyConversationTurnData>
  >
  implements FoldEventHandlers<typeof langyConversationTurnEvents, LangyConversationTurnData>
{
  readonly name = "langyConversationTurn";
  readonly version = LANGY_CONVERSATION_PROJECTION_VERSIONS.CONVERSATION_TURN;
  readonly store: StateProjectionStore<LangyConversationTurnData>;

  protected readonly events = langyConversationTurnEvents;

  /** One document per (conversationId, turnId). */
  key = (event: { type: string }): string => {
    const data = (event as { data?: { conversationId?: string; turnId?: string } }).data;
    return makeConversationTurnKey(data?.conversationId ?? "", data?.turnId ?? "");
  };

  static create(deps: {
    store: StateProjectionStore<LangyConversationTurnData>;
  }): LangyConversationTurnFoldProjection {
    return new LangyConversationTurnFoldProjection(deps);
  }

  constructor(deps: { store: StateProjectionStore<LangyConversationTurnData> }) {
    super();
    this.store = deps.store;
  }

  protected initState(): LangyConversationTurnFoldState {
    return initLangyConversationTurnState();
  }

  handleLangyConversationAgentTurnAccepted(
    event: LangyAgentTurnAcceptedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationToolCallInitiated(
    event: LangyToolCallInitiatedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationToolCallSucceeded(
    event: LangyToolCallSucceededEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationToolCallFailed(
    event: LangyToolCallFailedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationPlanUpdated(
    event: LangyPlanUpdatedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationAgentResponseFailed(
    event: LangyAgentResponseFailedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationAgentResponded(
    event: LangyAgentRespondedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationUserWaitStarted(
    event: LangyUserWaitStartedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationUserWaitEnded(
    event: LangyUserWaitEndedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationMemberMessageQueued(
    event: LangyMemberMessageQueuedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  handleLangyConversationQueuedMessageDropped(
    event: LangyQueuedMessageDroppedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }

  /** A priced model call of the turn, summed into `Cost` (ADR-232 decision 20). */
  handleLangyConversationTurnCostRecorded(
    event: LangyTurnCostRecordedEvent,
    state: LangyConversationTurnData,
  ): LangyConversationTurnData {
    return foldLangyConversationTurn(state, event);
  }
}
