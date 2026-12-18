import type { EventHandler, IntentExecutor, ProcessManagerApplier } from "@langwatch/eventing";
import { LANGY_CONVERSATION_EVENT_TYPES, LANGY_TITLE_SOURCE } from "@langwatch/langy-contract";

import {
  type LangyConversationProcessState,
  langyConversationProcessStateSchema,
  type LangyGenerateTitleIntent,
  type LangyProcessEventView,
  type LangyStartQueuedTurnIntent,
  type LangyWorkerDispatchIntent,
  LANGY_OUTBOX_LEASE_DURATION_MS,
  LANGY_PROCESS_INTENT_TYPES,
  langyGenerateTitleIntentSchema,
  langyProcessEventViewSchema,
  langyStartQueuedTurnIntentSchema,
  langyWorkerDispatchIntentSchema,
} from "./langy-conversation-process.schemas.ts";
import type { LangyConversationProcessingEvent } from "./langy-conversation-state.projection.ts";
import {
  LangyAgentTurnAcceptedEventSchema,
  LangyAgentRespondedEventSchema,
  LangyAgentResponseFailedEventSchema,
  LangyConversationArchivedEventSchema,
  LangyConversationMetadataUpdatedEventSchema,
  LangyConversationTitleGeneratedEventSchema,
  LangyConversationHandoffPendingEventSchema,
  LangyConversationHandoffConsumedEventSchema,
  LangyConversationStartedEventSchema,
  LangyConversationForkedEventSchema,
  LangyMessageRecordedEventSchema,
  LangyMessageImportedEventSchema,
  LangyToolCallInitiatedEventSchema,
  LangyToolCallSucceededEventSchema,
  LangyToolCallFailedEventSchema,
  LangyPlanUpdatedEventSchema,
  LangyMemberMessageQueuedEventSchema,
  LangyQueuedMessageDroppedEventSchema,
} from "./langy-conversation-state.projection.ts";
import type { LangyIntentEffects } from "./langy-conversation.intent.ts";
import {
  createLangyGenerateTitleIntent,
  createLangyStartQueuedTurnIntent,
  createLangyWorkerDispatchIntent,
} from "./langy-conversation.intent.ts";

/**
 * The content boundary (`toPayload`): narrows a committed Langy pipeline event to identities and
 * flags only.
 */
export function buildLangyProcessEventView(
  event: LangyConversationProcessingEvent,
): LangyProcessEventView {
  return {
    turnId: "turnId" in event.data ? (event.data.turnId ?? null) : null,
    outcome:
      event.type === LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED ? event.data.outcome : null,
    titleTouched:
      (event.type === LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED ||
        event.type === LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED) &&
      typeof event.data.title === "string",
    userId:
      event.type === LANGY_CONVERSATION_EVENT_TYPES.MEMBER_MESSAGE_QUEUED
        ? event.data.userId
        : null,
  };
}

const INITIAL_LANGY_PROCESS_STATE: LangyConversationProcessState = {
  currentTurnId: null,
  turnStatus: "idle",
  titleSource: LANGY_TITLE_SOURCE.DERIVED,
  autoTitleRequested: false,
  archived: false,
  pendingHandoffTurnId: null,
  queuedTurns: [],
  startingTurnId: null,
};

type LangyIntents = {
  [LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH]: {
    schema: typeof langyWorkerDispatchIntentSchema;
    run: IntentExecutor<LangyWorkerDispatchIntent>;
  };
  [LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE]: {
    schema: typeof langyGenerateTitleIntentSchema;
    run: IntentExecutor<LangyGenerateTitleIntent>;
  };
  [LANGY_PROCESS_INTENT_TYPES.START_QUEUED_TURN]: {
    schema: typeof langyStartQueuedTurnIntentSchema;
    run: IntentExecutor<LangyStartQueuedTurnIntent>;
  };
};

/**
 * Handlers receive the envelope payload built by {@link buildLangyProcessEventView}, not the raw
 * event, so they are typed `unknown` and parse the view — the same shape topic-clustering uses for
 * a process with a content boundary.
 */
type LangyHandler = EventHandler<LangyConversationProcessState, unknown, LangyIntents>;

/**
 * Automatic titling is a one-shot logical transition: the first SUCCESSFUL agent_responded while
 * the title is still the derived placeholder. Once requested, or once titleSource becomes auto or
 * user, no counter or timer may ever retitle.
 */
function shouldGenerateTitle(state: LangyConversationProcessState): boolean {
  return state.titleSource === LANGY_TITLE_SOURCE.DERIVED && !state.autoTitleRequested;
}

type LangyHandlerResult = ReturnType<LangyHandler>;
type LangyHandlerContext = Parameters<LangyHandler>[2];

/** The queue without one turn, and no start in flight for it any more. */
function withoutQueued(
  state: LangyConversationProcessState,
  turnId: string,
): LangyConversationProcessState {
  return {
    ...state,
    queuedTurns: state.queuedTurns.filter((queued) => queued.turnId !== turnId),
    startingTurnId: state.startingTurnId === turnId ? null : state.startingTurnId,
  };
}

/**
 * Asks for the oldest queued post to start when nothing runs. `trigger` keys the intent, so a
 * later end of turn asks again even if an earlier start is still retrying against admission.
 */
function startOldestQueued({
  state,
  ctx,
  trigger,
}: {
  state: LangyConversationProcessState;
  ctx: LangyHandlerContext;
  trigger: string;
}): LangyHandlerResult {
  const [oldest] = state.queuedTurns;
  if (state.archived || state.turnStatus === "running" || !oldest) return { state };
  return {
    state: { ...state, startingTurnId: oldest.turnId },
    intents: [
      ctx.intent(
        LANGY_PROCESS_INTENT_TYPES.START_QUEUED_TURN,
        `start-queued:${oldest.turnId}:${trigger}`,
        { conversationId: ctx.key, turnId: oldest.turnId, userId: oldest.userId },
      ),
    ],
  };
}

/** A turn ended: the oldest queued post, if any, is asked to start (ADR-232 decision 9). */
function afterTurnEnded({
  ended,
  turnId,
  ctx,
  intents = [],
}: {
  ended: LangyConversationProcessState;
  turnId: string;
  ctx: LangyHandlerContext;
  intents?: NonNullable<LangyHandlerResult["intents"]>;
}): LangyHandlerResult {
  const next = startOldestQueued({ state: ended, ctx, trigger: `after:${turnId}` });
  const all = [...intents, ...(next.intents ?? [])];
  return { state: next.state, intents: all.length > 0 ? all : undefined };
}

const handleMemberMessageQueued: LangyHandler = (state, payload, ctx) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (state.archived || view.turnId === null || view.userId === null) return { state };
  const known =
    state.currentTurnId === view.turnId ||
    state.queuedTurns.some((queued) => queued.turnId === view.turnId);
  if (known) return { state };
  const queued = {
    ...state,
    queuedTurns: [...state.queuedTurns, { turnId: view.turnId, userId: view.userId }],
  };
  // Nothing running as it lands (the turn ended first): it starts at once, unless one is starting.
  if (state.startingTurnId !== null) return { state: queued };
  return startOldestQueued({ state: queued, ctx, trigger: `queued:${view.turnId}` });
};

const handleQueuedMessageDropped: LangyHandler = (state, payload, ctx) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (view.turnId === null) return { state };
  const wasStarting = state.startingTurnId === view.turnId;
  const remaining = withoutQueued(state, view.turnId);
  if (!wasStarting) return { state: remaining };
  return startOldestQueued({ state: remaining, ctx, trigger: `dropped:${view.turnId}` });
};

const handleAgentTurnAccepted: LangyHandler = (stored, payload, ctx) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (stored.archived || view.turnId === null) return { state: stored };
  const state = withoutQueued(stored, view.turnId);
  // Postgres admission is authoritative. This guard is the final defence
  // for an older/misbehaving caller that bypassed it: never replace the
  // running turn or emit a second dispatch for the same conversation.
  if (state.turnStatus === "running" && state.currentTurnId !== view.turnId) {
    return { state };
  }
  return {
    state: { ...state, currentTurnId: view.turnId, turnStatus: "running" },
    intents: [
      ctx.intent(LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH, `dispatch:${view.turnId}`, {
        conversationId: ctx.key,
        turnId: view.turnId,
        resumeFromTurnId: state.pendingHandoffTurnId,
      }),
    ],
  };
};

const handleAgentResponded: LangyHandler = (state, payload, ctx) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (view.turnId === null || view.turnId !== state.currentTurnId) {
    return { state };
  }
  const succeeded = view.outcome !== "failed";
  const generateTitle = succeeded && !state.archived && shouldGenerateTitle(state);
  return afterTurnEnded({
    ended: {
      ...state,
      currentTurnId: null,
      turnStatus: succeeded ? "completed" : "failed",
      autoTitleRequested: state.autoTitleRequested || generateTitle,
    },
    turnId: view.turnId,
    ctx,
    intents: generateTitle
      ? [
          ctx.intent(LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE, `title:${view.turnId}`, {
            conversationId: ctx.key,
            turnId: view.turnId,
          }),
        ]
      : [],
  });
};

const handleAgentResponseFailed: LangyHandler = (state, payload, ctx) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (view.turnId === null || view.turnId !== state.currentTurnId) {
    return { state };
  }
  return afterTurnEnded({
    ended: { ...state, currentTurnId: null, turnStatus: "failed" },
    turnId: view.turnId,
    ctx,
  });
};

/** Archiving clears the queue: a closed conversation starts nothing more. */
const handleArchived: LangyHandler = (state) => ({
  state: {
    ...state,
    archived: true,
    currentTurnId: null,
    turnStatus: "idle",
    queuedTurns: [],
    startingTurnId: null,
  },
});

const handleMetadataUpdated: LangyHandler = (state, payload) => {
  const view = langyProcessEventViewSchema.parse(payload);
  // A manual rename is sticky and permanently suppresses auto titles.
  if (!view.titleTouched) return { state };
  return { state: { ...state, titleSource: LANGY_TITLE_SOURCE.USER } };
};

/** A title chosen at creation (a fork, the guided kickoff) is as sticky as a rename. */
const handleConversationStarted: LangyHandler = (state, payload) => {
  const view = langyProcessEventViewSchema.parse(payload);
  if (!view.titleTouched) return { state };
  return { state: { ...state, titleSource: LANGY_TITLE_SOURCE.USER } };
};

const handleTitleGenerated: LangyHandler = (state) => {
  if (state.titleSource === LANGY_TITLE_SOURCE.USER) return { state };
  return { state: { ...state, titleSource: LANGY_TITLE_SOURCE.AUTO } };
};

const handleHandoffPending: LangyHandler = (state, payload) => {
  const view = langyProcessEventViewSchema.parse(payload);
  // The turn handed off — it did not fail (ADR-048). Back to idle, keep
  // the turn id (identity only, never the token) so the next dispatch
  // can thread the resume.
  return {
    state: {
      ...state,
      currentTurnId: null,
      turnStatus: "idle",
      pendingHandoffTurnId: view.turnId,
    },
  };
};

const handleHandoffConsumed: LangyHandler = (state) => ({
  state: { ...state, pendingHandoffTurnId: null },
});

/**
 * Conversation-level or turn-progress activity with no process decision to make. Declared rather
 * than omitted.
 */
const handleNoDecision: LangyHandler = (state) => ({ state });

/**
 * Only the effect ports are injected; the topology — state, intents, the content boundary,
 * The Langy conversation process, as a pipeline declaration (ADR-049 §4,
 * ADR-052).
 */
export function langyConversationProcess(
  ports: LangyIntentEffects,
): ProcessManagerApplier<LangyConversationProcessingEvent> {
  return (pm) =>
    pm
      .state(langyConversationProcessStateSchema, INITIAL_LANGY_PROCESS_STATE)
      .intent(
        LANGY_PROCESS_INTENT_TYPES.WORKER_DISPATCH,
        langyWorkerDispatchIntentSchema,
        createLangyWorkerDispatchIntent(ports),
      )
      .intent(
        LANGY_PROCESS_INTENT_TYPES.GENERATE_TITLE,
        langyGenerateTitleIntentSchema,
        createLangyGenerateTitleIntent(ports),
      )
      .intent(
        LANGY_PROCESS_INTENT_TYPES.START_QUEUED_TURN,
        langyStartQueuedTurnIntentSchema,
        createLangyStartQueuedTurnIntent(ports),
      )
      .toPayload(langyProcessEventViewSchema, buildLangyProcessEventView)
      .on(LangyAgentTurnAcceptedEventSchema, handleAgentTurnAccepted)
      .on(LangyAgentRespondedEventSchema, handleAgentResponded)
      .on(LangyAgentResponseFailedEventSchema, handleAgentResponseFailed)
      .on(LangyConversationArchivedEventSchema, handleArchived)
      .on(LangyConversationMetadataUpdatedEventSchema, handleMetadataUpdated)
      .on(LangyConversationTitleGeneratedEventSchema, handleTitleGenerated)
      .on(LangyConversationHandoffPendingEventSchema, handleHandoffPending)
      .on(LangyConversationHandoffConsumedEventSchema, handleHandoffConsumed)
      .on(LangyConversationStartedEventSchema, handleConversationStarted)
      .on(LangyConversationForkedEventSchema, handleNoDecision)
      .on(LangyMessageRecordedEventSchema, handleNoDecision)
      .on(LangyMessageImportedEventSchema, handleNoDecision)
      .on(LangyToolCallInitiatedEventSchema, handleNoDecision)
      .on(LangyToolCallSucceededEventSchema, handleNoDecision)
      .on(LangyToolCallFailedEventSchema, handleNoDecision)
      .on(LangyPlanUpdatedEventSchema, handleNoDecision)
      .on(LangyMemberMessageQueuedEventSchema, handleMemberMessageQueued)
      .on(LangyQueuedMessageDroppedEventSchema, handleQueuedMessageDropped)
      // The lease MUST outlive the slowest accepted dispatch, or a healthy
      // long-running turn loses its lease mid-flight and a second instance
      // re-delivers it concurrently (the completing handler is then fenced out
      // and the message never retires). The generic 30s default is unsafe
      // against the dispatch budget. Previously set in the registry.
      .outbox({ leaseDurationMs: LANGY_OUTBOX_LEASE_DURATION_MS });
}
