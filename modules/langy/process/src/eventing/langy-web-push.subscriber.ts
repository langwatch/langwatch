/**
 * Langy's notifications leave from the server through Web Push: a long turn, a waiting card,
 * the `notify` tool; to the owner, or in a team conversation to the turn's actor (a command
 * permission still to the folder's owner), when they turned notifications on.
 * @see specs/langy/langy-notifications.feature
 */
import {
  createTenantId,
  type EventSubscriberDefinition,
  type StateProjectionStore,
} from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_ORIGIN,
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_NOTIFICATION_TOPIC,
  langyConversationPath,
  langyNotificationContent,
  langyNotificationTag,
  makeConversationTurnKey,
  type LangyConversationStateData,
  type LangyConversationTurnData,
  type LangyNotificationEvent,
} from "@langwatch/langy-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { LangyTurnHandoffRepository } from "../repositories/langy-live-turn.repository.ts";
import type { LangyConversationProcessingEvent } from "./langy-conversation-state.projection.ts";

const logger = createLogger("langwatch:langy:web-push");

const NOTIFY_TOOL_NAME = "notify";

/** The folded conversation, as far as a notification reads it. */
interface LangyWebPushConversationReader {
  /** Null until the conversation is folded. */
  find(params: { projectId: string; conversationId: string }): Promise<{
    ownerUserId: string | null;
    title: string | null;
    origin: string;
    /** Absent or private, the owner is notified, as before team Langy. */
    visibility?: string | null;
  } | null>;
}

/** When the turn began, from its folded document; null until it is folded. */
type LangyTurnStartReader = (params: {
  projectId: string;
  conversationId: string;
  turnId: string;
}) => Promise<number | null>;

/** Who started the turn, from its parked handoff; null once that has lapsed. */
type LangyTurnActorReader = (params: {
  projectId: string;
  conversationId: string;
  turnId: string;
}) => Promise<string | null>;

export interface LangyWebPushSubscriberDeps {
  conversations: LangyWebPushConversationReader;
  turnStartedAt: LangyTurnStartReader;
  turnActor: LangyTurnActorReader;
  users: Pick<UserApi, "getNotificationPreference">;
  projects: Pick<ProjectApi, "findSummaryById">;
  notifications: Pick<NotificationService, "requestWebPushDelivery">;
}

/** What an event is, before the turn length and the person's answer decide. */
type Candidate =
  | { kind: "turn_finished"; turnId: string }
  | { kind: "decision_needed"; turnId: string; permission: boolean }
  | { kind: "tool"; turnId: string; title: string; body: string }
  | { kind: "not_a_candidate" };

const NOT_A_CANDIDATE = { kind: "not_a_candidate" } as const;

function notifyToolCandidate({
  toolName,
  input,
  turnId,
}: {
  toolName: string;
  input?: unknown;
  turnId: string;
}): Candidate {
  if (toolName !== NOTIFY_TOOL_NAME) return NOT_A_CANDIDATE;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return NOT_A_CANDIDATE;
  const { title, body } = input as { title?: unknown; body?: unknown };
  if (typeof title !== "string" || title.trim() === "") return NOT_A_CANDIDATE;
  return { kind: "tool", turnId, title, body: typeof body === "string" ? body : "" };
}

/** Which events can become a notification; everything else never reaches the queue. */
function langyWebPushCandidate(event: LangyConversationProcessingEvent): Candidate {
  switch (event.type) {
    case LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED:
      return event.data.outcome === "completed"
        ? { kind: "turn_finished", turnId: event.data.turnId }
        : NOT_A_CANDIDATE;
    case LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED:
      return {
        kind: "decision_needed",
        turnId: event.data.turnId,
        permission: event.data.kind === "permission",
      };
    case LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED:
      return notifyToolCandidate(event.data);
    default:
      return NOT_A_CANDIDATE;
  }
}

export function createLangyWebPushSubscriber(
  deps: LangyWebPushSubscriberDeps,
): EventSubscriberDefinition<LangyConversationProcessingEvent> {
  return {
    name: "langyWebPush",
    eventTypes: [
      LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
      LANGY_CONVERSATION_EVENT_TYPES.USER_WAIT_STARTED,
      LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED,
    ],
    options: {
      deduplication: { makeId: (event) => `langy-web-push:${event.id}` },
      enqueue: {
        filter: (event) => langyWebPushCandidate(event).kind !== "not_a_candidate",
      },
    },
    handle: (event) => requestPush(deps, event),
  };
}

/**
 * Asks notification for the push an event is worth, keyed by the event so a redelivery asks
 * for the same push and notification queues it once.
 */
async function requestPush(
  deps: LangyWebPushSubscriberDeps,
  event: LangyConversationProcessingEvent,
): Promise<void> {
  const candidate = langyWebPushCandidate(event);
  if (candidate.kind === "not_a_candidate") return;
  const projectId = event.tenantId;
  const conversationId = String(event.aggregateId);

  const conversation = await deps.conversations.find({ projectId, conversationId });
  if (!conversation) {
    throw new Error(`langyConversation has not projected conversation ${conversationId} yet`);
  }
  // A run nobody watched has nobody to call back: its findings reach the person another way.
  if (conversation.origin === LANGY_CONVERSATION_ORIGIN.RUN) return;

  const notificationEvent = await toNotificationEvent(deps, candidate, {
    projectId,
    conversationId,
    occurredAt: event.occurredAt,
  });
  if (notificationEvent.kind === "not_a_candidate") return;
  const content = langyNotificationContent({
    event: notificationEvent,
    conversationTitle: conversation.title,
  });
  if (content.kind === "skip") return;

  // A team turn calls back whoever asked; a lapsed handoff sends nothing rather than the starter.
  // Command permissions on a connected folder are approved only by that folder's owner.
  const toSender =
    conversation.visibility === LANGY_CONVERSATION_VISIBILITY.TEAM &&
    !(candidate.kind === "decision_needed" && candidate.permission);
  const recipient = toSender
    ? await deps.turnActor({ projectId, conversationId, turnId: candidate.turnId })
    : conversation.ownerUserId;
  if (!recipient) return;

  const preference = await deps.users.getNotificationPreference({
    id: recipient,
    topic: LANGY_NOTIFICATION_TOPIC,
  });
  if (preference.choice !== "enabled") return;

  const project = await deps.projects.findSummaryById(projectId);
  if (!project) return;

  const { queued } = await deps.notifications.requestWebPushDelivery({
    userId: recipient,
    projectId,
    idempotencyKey: `langy:${event.id}`,
    topic: langyNotificationTag(conversationId),
    urgency: "high",
    message: {
      title: content.title,
      body: content.body,
      url: langyConversationPath({ projectSlug: project.slug, conversationId }),
      tag: langyNotificationTag(conversationId),
    },
  });
  if (queued > 0) {
    logger.debug({ conversationId, kind: candidate.kind, queued }, "Langy push queued");
  }
}

async function toNotificationEvent(
  deps: LangyWebPushSubscriberDeps,
  candidate: Exclude<Candidate, { kind: "not_a_candidate" }>,
  at: { projectId: string; conversationId: string; occurredAt: number },
): Promise<LangyNotificationEvent | { kind: "not_a_candidate" }> {
  if (candidate.kind !== "turn_finished") return candidate;
  const startedAt = await deps.turnStartedAt({
    projectId: at.projectId,
    conversationId: at.conversationId,
    turnId: candidate.turnId,
  });
  if (startedAt === null) return NOT_A_CANDIDATE;
  return { kind: "turn_finished", durationMs: at.occurredAt - startedAt };
}

/**
 * The readers over Langy's folded documents, keyed the way the projections write them, and the
 * turn's actor from its handoff, which the relay keeps alive while the turn runs.
 */
export function langyWebPushReaders(stores: {
  conversations: StateProjectionStore<LangyConversationStateData>;
  turns: StateProjectionStore<LangyConversationTurnData>;
  handoffs: Pick<LangyTurnHandoffRepository, "read">;
}): Pick<LangyWebPushSubscriberDeps, "conversations" | "turnStartedAt" | "turnActor"> {
  return {
    conversations: {
      async find({ projectId, conversationId }) {
        const read = await stores.conversations.get(conversationId, {
          tenantId: createTenantId(projectId),
          aggregateId: conversationId,
        });
        if (read.kind === "empty") return null;
        const { UserId, Title, Origin, Visibility } = read.projection.state;
        return {
          ownerUserId: UserId || null,
          title: Title,
          origin: Origin,
          visibility: Visibility,
        };
      },
    },
    async turnStartedAt({ projectId, conversationId, turnId }) {
      const read = await stores.turns.get(makeConversationTurnKey(conversationId, turnId), {
        tenantId: createTenantId(projectId),
        aggregateId: conversationId,
      });
      return read.kind === "empty" ? null : read.projection.state.StartedAt;
    },
    async turnActor({ projectId, conversationId, turnId }) {
      const lookup = await stores.handoffs.read({ conversationId, turnId });
      if (lookup.kind === "miss" || lookup.handoff.projectId !== projectId) return null;
      return lookup.handoff.actorUserId;
    },
  };
}
