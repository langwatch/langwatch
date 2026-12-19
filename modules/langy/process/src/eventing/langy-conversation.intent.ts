import type { Command, CommandHandler, IntentExecutor } from "@langwatch/eventing";
import {
  defineCommand,
  defineCommandSchema,
  EventUtils,
  stripEnvelope,
  withCommandEnvelope,
} from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_COMMAND_TYPES,
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_EVENT_VERSIONS,
  langyAgentRespondedEventDataSchema,
  langyAgentResponseFailedEventDataSchema,
  langyAgentTurnAcceptedEventDataSchema,
  langyConversationArchivedEventDataSchema,
  langyConversationForkedEventDataSchema,
  langyConversationHandoffConsumedEventDataSchema,
  langyConversationHandoffPendingEventDataSchema,
  langyConversationMetadataUpdatedEventDataSchema,
  langyConversationStartedEventDataSchema,
  langyConversationTitleGeneratedEventDataSchema,
  langyLocalControlRequestedEventDataSchema,
  langyLocalPolicyChangedEventDataSchema,
  langyLocalWorkspaceConnectedEventDataSchema,
  langyLocalWorkspaceDisconnectedEventDataSchema,
  langyMemberMessageQueuedEventDataSchema,
  langyMessageImportedEventDataSchema,
  langyMessageRecordedEventDataSchema,
  langyPlanUpdatedEventDataSchema,
  langyQueuedMessageDroppedEventDataSchema,
  langyTurnCostRecordedEventDataSchema,
  langyToolCallFailedEventDataSchema,
  langyToolCallInitiatedEventDataSchema,
  langyToolCallSucceededEventDataSchema,
  langyUserWaitEndedEventDataSchema,
  langyUserWaitStartedEventDataSchema,
} from "@langwatch/langy-contract";
import { z } from "zod";

import type {
  LangyGenerateTitleIntent,
  LangyStartQueuedTurnIntent,
  LangyWorkerDispatchIntent,
} from "./langy-conversation-process.schemas.ts";
import type { LangyConversationProcessingEvent } from "./langy-conversation-state.projection.ts";

interface LangyWorkerDispatcher {
  dispatchTurn(params: LangyWorkerDispatchIntent & { projectId: string }): Promise<void>;
}

interface LangyTitleGeneration {
  generateTitle(params: LangyGenerateTitleIntent & { projectId: string }): Promise<void>;
}

/** Starts a queued post as its author, or drops it when they may no longer write. */
interface LangyQueuedTurnStarter {
  startQueuedTurn(params: LangyStartQueuedTurnIntent & { projectId: string }): Promise<void>;
}

export interface LangyIntentEffects {
  workerDispatch: LangyWorkerDispatcher;
  titleGeneration: LangyTitleGeneration;
  queuedTurns: LangyQueuedTurnStarter;
}

export const createLangyWorkerDispatchIntent =
  (ports: LangyIntentEffects): IntentExecutor<LangyWorkerDispatchIntent> =>
  async (payload, context) => {
    await ports.workerDispatch.dispatchTurn({
      ...payload,
      projectId: context.projectId,
    });
  };

export const createLangyStartQueuedTurnIntent =
  (ports: LangyIntentEffects): IntentExecutor<LangyStartQueuedTurnIntent> =>
  async (payload, context) => {
    await ports.queuedTurns.startQueuedTurn({ ...payload, projectId: context.projectId });
  };

export const createLangyGenerateTitleIntent =
  (ports: LangyIntentEffects): IntentExecutor<LangyGenerateTitleIntent> =>
  async (payload, context) => {
    await ports.titleGeneration.generateTitle({
      ...payload,
      projectId: context.projectId,
    });
  };

/**
 * Langy conversation commands. Most are pure 1:1 command → event mappings via defineCommand;
 * AcceptAgentTurn deliberately emits one ordered boundary batch. Aggregate = `langy_conversation`,
 * aggregateId = conversationId, TenantId = projectId.
 */

/** CreateConversation → conversation_started (explicit creation). */
export const CreateConversationCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.CREATE_CONVERSATION,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_STARTED,
  aggregateType: "langy_conversation",
  schema: langyConversationStartedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:created`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/** ForkConversation → conversation_forked (new aggregate with source lineage). */
export const ForkConversationCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.FORK_CONVERSATION,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_FORKED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_FORKED,
  aggregateType: "langy_conversation",
  schema: langyConversationForkedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:forked`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.conversation.source_id": d.sourceConversationId,
  }),
});

/** RecordMessage → message_recorded. */
export const RecordMessageCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.RECORD_MESSAGE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.MESSAGE_RECORDED,
  aggregateType: "langy_conversation",
  schema: langyMessageRecordedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:message:${d.messageId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.message.id": d.messageId,
    "payload.role": d.role,
  }),
});

/** ImportMessage → message_imported (history copy, never a live turn). */
export const ImportMessageCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.IMPORT_MESSAGE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_IMPORTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.MESSAGE_IMPORTED,
  aggregateType: "langy_conversation",
  schema: langyMessageImportedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:import:${d.sourceMessageId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.conversation.source_id": d.sourceConversationId,
    "payload.message.id": d.messageId,
    "payload.message.source_id": d.sourceMessageId,
  }),
});

/**
 * AcceptAgentTurn atomically stores the accepted turn and, when resuming, the prior handoff
 * consumption. The token itself stays out of the event log; only the producing turn id is recorded.
 */
const acceptAgentTurnDataSchema = z.object({
  ...langyAgentTurnAcceptedEventDataSchema.shape,
  conversationStart: langyConversationStartedEventDataSchema
    .omit({ conversationId: true })
    .optional(),
  userMessage: langyMessageRecordedEventDataSchema.omit({ conversationId: true }).optional(),
  consumeHandoffTurnId: z.string().optional(),
});
const acceptAgentTurnCommandSchema = withCommandEnvelope(acceptAgentTurnDataSchema);
type LangyAcceptAgentTurnCommandData = z.infer<typeof acceptAgentTurnCommandSchema>;

export class AcceptAgentTurnCommand implements CommandHandler<
  Command<LangyAcceptAgentTurnCommandData>,
  LangyConversationProcessingEvent
> {
  static readonly schema = defineCommandSchema(
    LANGY_CONVERSATION_COMMAND_TYPES.ACCEPT_AGENT_TURN,
    acceptAgentTurnCommandSchema,
  );

  static getAggregateId(data: LangyAcceptAgentTurnCommandData): string {
    return data.conversationId;
  }

  static getSpanAttributes(
    data: LangyAcceptAgentTurnCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.conversation.id": data.conversationId,
      "payload.turn.id": data.turnId,
    };
  }

  handle(command: Command<LangyAcceptAgentTurnCommandData>): LangyConversationProcessingEvent[] {
    const data = stripEnvelope(command.data);
    const { conversationStart, userMessage, consumeHandoffTurnId, ...acceptedData } = data;
    const events: LangyConversationProcessingEvent[] = [];

    if (conversationStart) {
      events.push(
        EventUtils.createEvent({
          aggregateType: "langy_conversation",
          aggregateId: data.conversationId,
          tenantId: command.tenantId,
          type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
          version: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_STARTED,
          data: { conversationId: data.conversationId, ...conversationStart },
          occurredAt: command.data.occurredAt,
          idempotencyKey: `${command.data.tenantId}:${data.conversationId}:created`,
        }) as LangyConversationProcessingEvent,
      );
    }

    if (userMessage) {
      events.push(
        EventUtils.createEvent({
          aggregateType: "langy_conversation",
          aggregateId: data.conversationId,
          tenantId: command.tenantId,
          type: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED,
          version: LANGY_CONVERSATION_EVENT_VERSIONS.MESSAGE_RECORDED,
          data: { conversationId: data.conversationId, ...userMessage },
          occurredAt: command.data.occurredAt + events.length,
          idempotencyKey: `${command.data.tenantId}:${data.conversationId}:message:${userMessage.messageId}`,
        }) as LangyConversationProcessingEvent,
      );
    }

    const accepted = EventUtils.createEvent({
      aggregateType: "langy_conversation",
      aggregateId: data.conversationId,
      tenantId: command.tenantId,
      type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
      version: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_TURN_ACCEPTED,
      data: acceptedData,
      occurredAt: command.data.occurredAt + events.length,
      idempotencyKey: `${command.data.tenantId}:${data.conversationId}:turn-accepted:${data.turnId}`,
    }) as LangyConversationProcessingEvent;

    events.push(accepted);
    if (!consumeHandoffTurnId) return events;
    const consumed = EventUtils.createEvent({
      aggregateType: "langy_conversation",
      aggregateId: data.conversationId,
      tenantId: command.tenantId,
      type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_CONSUMED,
      version: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_HANDOFF_CONSUMED,
      data: {
        conversationId: data.conversationId,
        turnId: consumeHandoffTurnId,
      },
      occurredAt: command.data.occurredAt + events.length,
      idempotencyKey: `${command.data.tenantId}:${data.conversationId}:handoff-consumed:${consumeHandoffTurnId}`,
    }) as LangyConversationProcessingEvent;
    events.push(consumed);
    return events;
  }
}

// NOTE: status_reported / progress_reported are EPHEMERAL signals, not durable commands — they are
// published to the Redis buffer via LangyEphemeralPublisher The commands below ARE durable: a
// meaningful result the agent produces during a response (a tool call it ran, an intermediate
// answer, a hard failure) is worth persisting on the event log,
// (see ../ephemeral.ts), never dispatched through this pipeline (ADR-046).

/** InitiateToolCall → tool_call_initiated (a durable response milestone). */
export const InitiateToolCallCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.INITIATE_TOOL_CALL,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_INITIATED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.TOOL_CALL_INITIATED,
  aggregateType: "langy_conversation",
  schema: langyToolCallInitiatedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:tool-start:${d.toolCallId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.tool.name": d.toolName,
  }),
});

/** SucceedToolCall → tool_call_succeeded (a durable response milestone). */
export const SucceedToolCallCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.SUCCEED_TOOL_CALL,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.TOOL_CALL_SUCCEEDED,
  aggregateType: "langy_conversation",
  schema: langyToolCallSucceededEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:tool-done:${d.toolCallId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.tool.name": d.toolName,
  }),
});

/**
 * FailToolCall → tool_call_failed (a durable response milestone).
 */
export const FailToolCallCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.FAIL_TOOL_CALL,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_FAILED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.TOOL_CALL_FAILED,
  aggregateType: "langy_conversation",
  schema: langyToolCallFailedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:tool-done:${d.toolCallId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.tool.name": d.toolName,
  }),
});

/**
 * UpdatePlan → plan_updated (a durable snapshot of the agent's todo list). Snapshot-typed, last-
 * write-wins on the turn fold.
 */
export const UpdatePlanCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.UPDATE_PLAN,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.PLAN_UPDATED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.PLAN_UPDATED,
  aggregateType: "langy_conversation",
  schema: langyPlanUpdatedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:plan:${d.turnId}:${d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.plan.items": d.items.length,
  }),
});

/**
 * FailAgentResponse → agent_response_failed. The terminal a stalled/orphaned response reaches when
 * there is no answer to carry (the liveness sweep drains it). Distinct from
 * RecordAgentResponse/agent_responded, which carries the completed answer.
 */
export const FailAgentResponseCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.FAIL_AGENT_RESPONSE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_RESPONSE_FAILED,
  aggregateType: "langy_conversation",
  schema: langyAgentResponseFailedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:turn-terminal:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
  }),
});

/**
 * RecordAgentResponse → agent_responded (the whole final answer, source of
 * truth). Shares the `turn-terminal` idempotency slot with FailAgentResponse —
 * see that command's doc.
 */
export const RecordAgentResponseCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.RECORD_AGENT_RESPONSE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.AGENT_RESPONDED,
  aggregateType: "langy_conversation",
  schema: langyAgentRespondedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:turn-terminal:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.outcome": d.outcome,
  }),
});

/** ArchiveConversation → conversation_archived (soft-delete). */
export const ArchiveConversationCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.ARCHIVE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.ARCHIVED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.ARCHIVED,
  aggregateType: "langy_conversation",
  schema: langyConversationArchivedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:archive`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * GenerateConversationTitle → conversation_title_generated (auto title). Dispatched after a
 * successful agent-response boundary while the title is still derived. Idempotency is scoped to the
 * triggering turn, so duplicate delivery cannot record a second automatic title.
 */
export const GenerateConversationTitleCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.GENERATE_TITLE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.TITLE_GENERATED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.TITLE_GENERATED,
  aggregateType: "langy_conversation",
  schema: langyConversationTitleGeneratedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  // The process-outbox effect supplies turnId. occurredAt is retained only for
  // trusted command callers that do not originate from an agent response.
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:title:${d.turnId ?? d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.title.source": d.source,
    "payload.model": d.model,
  }),
});

/**
 * UpdateConversationMetadata → conversation_metadata_updated (rename/share).
 * Beyond the prescribed vocabulary — see ADR-046 open question 1.
 */
export const UpdateConversationMetadataCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.UPDATE_METADATA,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.METADATA_UPDATED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.METADATA_UPDATED,
  aggregateType: "langy_conversation",
  schema: langyConversationMetadataUpdatedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:metadata:${d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * opaque, worker-authored resume token for a turn that checkpointed on pod termination. Idempotency
 * keyed on the turn so a retried handoff writes one event.
 * RecordTurnHandoff → conversation_handoff_pending (ADR-048). Persists the
 */
export const RecordTurnHandoffCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.RECORD_TURN_HANDOFF,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_PENDING,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_HANDOFF_PENDING,
  aggregateType: "langy_conversation",
  schema: langyConversationHandoffPendingEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:handoff:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
  }),
});

/**
 * ConsumeTurnHandoff → conversation_handoff_consumed (ADR-048). Clears the
 * pending token once the next turn has threaded it to a fresh worker.
 * Idempotency keyed on the turn so a double-consume collapses to one event.
 */
export const ConsumeTurnHandoffCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.CONSUME_TURN_HANDOFF,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_HANDOFF_CONSUMED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.CONVERSATION_HANDOFF_CONSUMED,
  aggregateType: "langy_conversation",
  schema: langyConversationHandoffConsumedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:handoff-consumed:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
  }),
});

/**
 * RequestLocalControl → local_control_requested (ADR-129). The code access
 * card asked the developer for a folder. One event per request id, so the
 * card that renders it can be redrawn without a second record.
 */
export const RequestLocalControlCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.REQUEST_LOCAL_CONTROL,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.LOCAL_CONTROL_REQUESTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.LOCAL_CONTROL_REQUESTED,
  aggregateType: "langy_conversation",
  schema: langyLocalControlRequestedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:local-request:${d.requestId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * ConnectLocalWorkspace → local_workspace_connected. Keyed on the command line
 * instance, so a socket that reconnects under the same instance records one
 * connection rather than one per network blip.
 */
export const ConnectLocalWorkspaceCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.CONNECT_LOCAL_WORKSPACE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_CONNECTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.LOCAL_WORKSPACE_CONNECTED,
  aggregateType: "langy_conversation",
  schema: langyLocalWorkspaceConnectedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:local-connect:${d.instanceId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * DisconnectLocalWorkspace → local_workspace_disconnected. One terminal per
 * instance: a Ctrl-C racing the presence sweep collapses to one event.
 */
export const DisconnectLocalWorkspaceCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.DISCONNECT_LOCAL_WORKSPACE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.LOCAL_WORKSPACE_DISCONNECTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.LOCAL_WORKSPACE_DISCONNECTED,
  aggregateType: "langy_conversation",
  schema: langyLocalWorkspaceDisconnectedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:local-disconnect:${d.instanceId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * ChangeLocalPolicy → local_policy_changed. The developer's consent to run
 * without permission cards, or their taking it back. Each choice is its own
 * event, so the record reads as the sequence of decisions it was.
 */
export const ChangeLocalPolicyCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.CHANGE_LOCAL_POLICY,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.LOCAL_POLICY_CHANGED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.LOCAL_POLICY_CHANGED,
  aggregateType: "langy_conversation",
  schema: langyLocalPolicyChangedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:local-policy:${d.occurredAt}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
  }),
});

/**
 * StartUserWait → user_wait_started (ADR-129). The durable half of a card the
 * developer has to answer, so a reload mid-turn renders it again.
 */
export const StartUserWaitCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.START_USER_WAIT,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.USER_WAIT_STARTED,
  aggregateType: "langy_conversation",
  schema: langyUserWaitStartedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:wait-start:${d.waitId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.wait.kind": d.kind,
  }),
});

/**
 * EndUserWait → user_wait_ended. Answer/expiry/cancel share one idempotency
 * slot; first recorded wins, so a late answer to an expired card is a no-op.
 */
export const EndUserWaitCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.END_USER_WAIT,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_ENDED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.USER_WAIT_ENDED,
  aggregateType: "langy_conversation",
  schema: langyUserWaitEndedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:wait-end:${d.waitId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.wait.outcome": d.outcome,
  }),
});

/**
 * QueueMemberMessage → member_message_queued (ADR-232 decision 9). Keyed on the turn, whose id
 * is the post's identity, so a replayed post queues once.
 */
export const QueueMemberMessageCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.QUEUE_MEMBER_MESSAGE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.MEMBER_MESSAGE_QUEUED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.MEMBER_MESSAGE_QUEUED,
  aggregateType: "langy_conversation",
  schema: langyMemberMessageQueuedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:member-queued:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
  }),
});

/** DropQueuedMessage → queued_message_dropped. One drop per queued turn. */
export const DropQueuedMessageCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.DROP_QUEUED_MESSAGE,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.QUEUED_MESSAGE_DROPPED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.QUEUED_MESSAGE_DROPPED,
  aggregateType: "langy_conversation",
  schema: langyQueuedMessageDroppedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:queued-dropped:${d.turnId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.drop.reason": d.reason,
  }),
});

/**
 * RecordTurnCost → turn_cost_recorded (ADR-232 decision 20). Keyed on the gateway request, so a
 * redelivered spend fact records its call once.
 */
export const RecordTurnCostCommand = defineCommand({
  commandType: LANGY_CONVERSATION_COMMAND_TYPES.RECORD_TURN_COST,
  eventType: LANGY_CONVERSATION_EVENT_TYPES.TURN_COST_RECORDED,
  eventVersion: LANGY_CONVERSATION_EVENT_VERSIONS.TURN_COST_RECORDED,
  aggregateType: "langy_conversation",
  schema: langyTurnCostRecordedEventDataSchema,
  aggregateId: (d) => d.conversationId,
  idempotencyKey: (d) => `${d.tenantId}:${d.conversationId}:turn-cost:${d.gatewayRequestId}`,
  spanAttributes: (d) => ({
    "payload.conversation.id": d.conversationId,
    "payload.turn.id": d.turnId,
    "payload.gateway_request.id": d.gatewayRequestId,
  }),
});
