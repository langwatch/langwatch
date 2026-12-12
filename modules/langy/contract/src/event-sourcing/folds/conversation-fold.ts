/**
 * The Langy conversation SPINE fold (ADR-059 §1), pure like `turnFold.ts`.
 * Models server-only columns; a future client wire schema must exclude them.
 */
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_STATUS,
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_TITLE_SOURCE,
  type LangyTitleSource,
} from "../../constants.ts";
import type {
  LangyAgentResponseFailedEventData,
  LangyAgentRespondedEventData,
  LangyAgentTurnAcceptedEventData,
  LangyConversationArchivedEventData,
  LangyConversationForkedEventData,
  LangyConversationHandoffConsumedEventData,
  LangyConversationHandoffPendingEventData,
  LangyConversationMetadataUpdatedEventData,
  LangyConversationStartedEventData,
  LangyConversationTitleGeneratedEventData,
  LangyMessageImportedEventData,
  LangyMessageRecordedEventData,
  LangyToolCallFailedEventData,
  LangyToolCallInitiatedEventData,
  LangyToolCallSucceededEventData,
} from "../contracts/langy.events.ts";

/**
 * Conversation-level operational state, no message content (separate
 * projection). One type: the fold computes, the store just reads/writes.
 */
export interface LangyConversationStateData {
  ConversationId: string;
  /** Owner. Set once, from the first message (first-writer-wins). */
  UserId: string;
  Title: string | null;
  /** Where `Title` came from: `derived` < `auto` < `user` (sticky). */
  TitleSource: LangyTitleSource;
  /** `interactive` or `run`, set once by the event that started the conversation. */
  Origin: string;
  /** A `LangyConversationScopeType`; null when none was recorded, so the project decides it. */
  ScopeType: string | null;
  /** `team` or `private`; a conversation started without one is private (ADR-232). */
  Visibility: string;
  Status: string;
  IsShared: boolean;
  SharedAt: number | null;
  SharedById: string | null;
  MessageCount: number;
  LastActivityAt: number | null;
  /**
   * The turn in flight, or null when idle. LIVENESS is NOT tracked here — it
   * lives in the Redis signal buffer (ADR-046).
   */
  CurrentTurnId: string | null;
  LastError: string | null;
  /** Latest accepted turn's model (provider-prefixed); seeds the composer's picker on reopen. */
  LastModel: string | null;
  /** ADR-048 shutdown-handoff resume token; SERVER-ONLY, never surfaced to a client. */
  PendingHandoffToken: string | null;
  PendingHandoffTurnId: string | null;
  /** Per-conversation `runToken` HMAC key. SERVER-ONLY: worker-provisioning path only. */
  RunToken: string | null;
  ArchivedAt: number | null;
  /** Messages CI started on a pull request since the person last wrote; theirs resets it to 0. */
  CiFollowUpsInARow: number;
  CreatedAt: number;
  UpdatedAt: number;
  LastEventOccurredAt: number;
}

/** The fold-owned fields, before the projection machinery stamps bookkeeping. */
export type LangyConversationStateFoldState = Omit<
  LangyConversationStateData,
  "CreatedAt" | "UpdatedAt" | "LastEventOccurredAt"
>;

export function initLangyConversationState(): LangyConversationStateFoldState {
  return {
    ConversationId: "",
    UserId: "",
    Title: null,
    TitleSource: LANGY_TITLE_SOURCE.DERIVED,
    Origin: LANGY_CONVERSATION_ORIGIN.INTERACTIVE,
    ScopeType: null,
    Visibility: LANGY_CONVERSATION_VISIBILITY.PRIVATE,
    Status: LANGY_CONVERSATION_STATUS.ACTIVE,
    IsShared: false,
    SharedAt: null,
    SharedById: null,
    MessageCount: 0,
    LastActivityAt: null,
    CurrentTurnId: null,
    LastError: null,
    LastModel: null,
    PendingHandoffToken: null,
    PendingHandoffTurnId: null,
    RunToken: null,
    ArchivedAt: null,
    CiFollowUpsInARow: 0,
  };
}

/** The portable shape of one spine event: what the fold actually reads. */
interface SpineFoldEvent<Type extends string, Data> {
  type: Type;
  occurredAt: number;
  data: Data;
}

/** The whole spine vocabulary, discriminated on `type`. */
export type LangyConversationStateEvent =
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
      LangyConversationStartedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_FORKED,
      LangyConversationForkedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED,
      LangyMessageRecordedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_IMPORTED,
      LangyMessageImportedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
      LangyAgentTurnAcceptedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_INITIATED,
      LangyToolCallInitiatedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED,
      LangyToolCallSucceededEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_FAILED,
      LangyToolCallFailedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED,
      LangyAgentResponseFailedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
      LangyAgentRespondedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.ARCHIVED,
      LangyConversationArchivedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED,
      LangyConversationMetadataUpdatedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_PENDING,
      LangyConversationHandoffPendingEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_CONSUMED,
      LangyConversationHandoffConsumedEventData
    >
  | SpineFoldEvent<
      typeof LANGY_CONVERSATION_EVENT_TYPES.TITLE_GENERATED,
      LangyConversationTitleGeneratedEventData
    >;

/**
 * An archived conversation stays archived regardless of what a later event
 * proposes — replay determinism, and a stray late message can't un-archive.
 */
function nextStatus(state: LangyConversationStateFoldState, proposed: string): string {
  return state.ArchivedAt != null ? LANGY_CONVERSATION_STATUS.ARCHIVED : proposed;
}

function foldConversationStarted<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED }
  >,
): S {
  const eventTitle = event.data.title;
  const initialTitle = eventTitle && eventTitle.length > 0 ? eventTitle : null;
  // First writer wins for owner/title; an explicit creation seeds them
  // before any message, but never demotes an existing title source.
  const title = state.Title ?? initialTitle;
  const titleSource =
    state.Title == null && initialTitle != null ? LANGY_TITLE_SOURCE.DERIVED : state.TitleSource;
  return {
    ...state,
    ConversationId: state.ConversationId || event.data.conversationId,
    UserId: state.UserId || event.data.userId,
    Title: title,
    TitleSource: titleSource,
    // An event stored before origins existed names none, and leaves the origin as it is.
    Origin: event.data.origin ?? state.Origin,
    // Absent while team Langy is off or before scopes existed: private, scope from the project.
    ScopeType: event.data.scopeType ?? state.ScopeType,
    Visibility: event.data.visibility ?? state.Visibility,
    Status: nextStatus(state, LANGY_CONVERSATION_STATUS.ACTIVE),
    LastActivityAt: state.LastActivityAt ?? event.occurredAt,
    // First-writer-wins: the runToken is minted once at creation and never
    // rotated, so an already-set value survives a (retried) started event.
    RunToken: state.RunToken ?? event.data.runToken ?? null,
  };
}

function foldMessageRecorded<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED }
  >,
): S {
  const eventTitle = event.data.title;
  const derivedTitle = eventTitle && eventTitle.length > 0 ? eventTitle : null;
  // First non-empty title wins (a placeholder from the first message).
  const title = state.Title ?? derivedTitle;
  // Only stamp `derived` when THIS message is the one that first set the
  // title. Once a title exists (derived/auto/user), the source is
  // untouched — a later message must never demote a user/auto title.
  const titleSource =
    state.Title == null && derivedTitle != null ? LANGY_TITLE_SOURCE.DERIVED : state.TitleSource;
  return {
    ...state,
    ConversationId: state.ConversationId || event.data.conversationId,
    // First writer wins: the first message's userId owns the conversation.
    UserId: state.UserId || event.data.userId,
    Title: title,
    TitleSource: titleSource,
    // Only a message from the developer opens the conversation for a turn.
    // A notice recorded by the platform (the shared folder disconnected,
    // say) is news, not a question: it lands in the transcript and leaves
    // the status where it was, so the panel does not sit on a working
    // state waiting for an answer that nobody is writing.
    Status:
      event.data.role === "user"
        ? nextStatus(state, LANGY_CONVERSATION_STATUS.ACTIVE)
        : nextStatus(state, state.Status),
    MessageCount: state.MessageCount + 1,
    LastActivityAt: event.occurredAt,
    CiFollowUpsInARow: nextCiFollowUpsInARow(state, event.data),
  };
}

/** A message CI started counts one more in a row; one the person wrote starts again from 0. */
function nextCiFollowUpsInARow(
  state: LangyConversationStateFoldState,
  message: Pick<LangyMessageRecordedEventData, "role" | "ciFollowUp">,
): number {
  if (message.role !== "user") return state.CiFollowUpsInARow;
  return message.ciFollowUp ? state.CiFollowUpsInARow + 1 : 0;
}

function foldAgentResponseFailed<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED }
  >,
): S {
  // Only the turn CURRENTLY in flight can fail. A late failure for a turn
  // that already reached a terminal must not overwrite a completed
  // conversation with FAILED + LastError — that buried successful answers
  // under an error card. The event still exists on the log (audit); the
  // fold just refuses to let it regress the state.
  if (event.data.turnId !== state.CurrentTurnId) {
    return {
      ...state,
      ConversationId: state.ConversationId || event.data.conversationId,
    };
  }
  return {
    ...state,
    ConversationId: state.ConversationId || event.data.conversationId,
    Status: nextStatus(state, LANGY_CONVERSATION_STATUS.FAILED),
    CurrentTurnId: null,
    LastError: event.data.error,
    LastActivityAt: event.occurredAt,
  };
}

function foldAgentResponded<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED }
  >,
): S {
  const failed = event.data.outcome === "failed";
  return {
    ...state,
    ConversationId: state.ConversationId || event.data.conversationId,
    // The final answer is one message on the conversation.
    MessageCount: state.MessageCount + 1,
    Status: nextStatus(
      state,
      failed ? LANGY_CONVERSATION_STATUS.FAILED : LANGY_CONVERSATION_STATUS.IDLE,
    ),
    CurrentTurnId: null,
    LastError: failed ? (event.data.error ?? "unknown error") : null,
    LastActivityAt: event.occurredAt,
  };
}

function foldMetadataUpdated<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED }
  >,
): S {
  const next = { ...state };
  next.ConversationId = state.ConversationId || event.data.conversationId;
  if (event.data.title !== undefined) {
    next.Title = event.data.title;
    // A manual rename is sticky: mark the source `user` so no later auto
    // regeneration can override it. Clearing the title (null) still
    // counts as a deliberate user choice.
    next.TitleSource = LANGY_TITLE_SOURCE.USER;
  }
  if (event.data.isShared !== undefined) {
    next.IsShared = event.data.isShared;
    next.SharedAt = event.data.isShared ? event.occurredAt : null;
    next.SharedById = event.data.isShared
      ? (event.data.sharedById ?? state.SharedById ?? null)
      : null;
  }
  return next;
}

function foldTitleGenerated<S extends LangyConversationStateFoldState>(
  state: S,
  event: Extract<
    LangyConversationStateEvent,
    { type: typeof LANGY_CONVERSATION_EVENT_TYPES.TITLE_GENERATED }
  >,
): S {
  const base = {
    ...state,
    ConversationId: state.ConversationId || event.data.conversationId,
  };
  if (state.TitleSource === LANGY_TITLE_SOURCE.USER) {
    return base;
  }
  return {
    ...base,
    Title: event.data.title,
    TitleSource: LANGY_TITLE_SOURCE.AUTO,
  };
}

/** Fold ONE spine event onto the conversation state. Pure and total. */
export function foldLangyConversationState<S extends LangyConversationStateFoldState>(
  state: S,
  event: LangyConversationStateEvent,
): S {
  switch (event.type) {
    case LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED: {
      return foldConversationStarted(state, event);
    }
    case LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_FORKED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        UserId: state.UserId || event.data.userId,
        Title: state.Title ?? event.data.title,
        // A fork title is chosen as part of the user's explicit fork action.
        // Keep it sticky so the title process cannot later rename the copy.
        TitleSource: state.Title == null ? LANGY_TITLE_SOURCE.USER : state.TitleSource,
        // A fork of a run carries the run's history, so it keeps the run's origin.
        Origin: event.data.origin ?? state.Origin,
        Status: nextStatus(state, LANGY_CONVERSATION_STATUS.IDLE),
        LastActivityAt: state.LastActivityAt ?? event.occurredAt,
        RunToken: state.RunToken ?? event.data.runToken,
      };
    }
    case LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED: {
      return foldMessageRecorded(state, event);
    }
    case LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_IMPORTED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        Status: nextStatus(state, LANGY_CONVERSATION_STATUS.IDLE),
        MessageCount: state.MessageCount + 1,
        LastActivityAt: event.occurredAt,
      };
    }
    case LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        Status: nextStatus(state, LANGY_CONVERSATION_STATUS.RUNNING),
        CurrentTurnId: event.data.turnId,
        LastModel: event.data.model ?? state.LastModel,
        LastActivityAt: event.occurredAt,
      };
    }
    // Tool calls are DURABLE, meaningful transitions (an audit of what the
    // agent did); they bump LastActivityAt. They are NOT liveness heartbeats —
    // those are ephemeral and never reach the fold.
    case LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_INITIATED:
    case LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED:
    case LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_FAILED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        LastActivityAt: event.occurredAt,
      };
    }
    case LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED: {
      return foldAgentResponseFailed(state, event);
    }
    case LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED: {
      return foldAgentResponded(state, event);
    }
    case LANGY_CONVERSATION_EVENT_TYPES.ARCHIVED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        Status: LANGY_CONVERSATION_STATUS.ARCHIVED,
        ArchivedAt: event.occurredAt,
      };
    }
    case LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED: {
      return foldMetadataUpdated(state, event);
    }
    // ADR-048: a turn checkpointed on shutdown. Store the opaque resume token
    // and the turn it belongs to, CLEAR CurrentTurnId (the turn handed off —
    // it did not fail), and return the conversation to idle so the next
    // message can pick the token up. Never un-archives (nextStatus guards it).
    case LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_PENDING: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        Status: nextStatus(state, LANGY_CONVERSATION_STATUS.IDLE),
        CurrentTurnId: null,
        PendingHandoffToken: event.data.token,
        PendingHandoffTurnId: event.data.turnId,
        LastActivityAt: event.occurredAt,
      };
    }
    // ADR-048: the next turn threaded the pending token to a fresh worker.
    // Clear it so it is consumed exactly once. Idempotent on the command, so
    // replaying this is a no-op on an already-cleared fold.
    case LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_CONSUMED: {
      return {
        ...state,
        ConversationId: state.ConversationId || event.data.conversationId,
        PendingHandoffToken: null,
        PendingHandoffTurnId: null,
      };
    }
    // An auto title from the process-outbox title effect. Updates the title
    // ONLY when the user has not renamed the conversation — a `user` source is
    // sticky and wins over any auto title, even on replay. No activity bump /
    // count change: an auto title is metadata refinement, not activity.
    case LANGY_CONVERSATION_EVENT_TYPES.TITLE_GENERATED: {
      return foldTitleGenerated(state, event);
    }
  }
}
