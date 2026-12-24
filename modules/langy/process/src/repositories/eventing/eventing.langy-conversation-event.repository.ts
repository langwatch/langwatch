import type { EventReadSeat, TenantId } from "@langwatch/eventing";
import { LANGY_CONVERSATION_PROCESSING_EVENT_TYPES } from "@langwatch/langy-contract";

import type { LangyConversationProcessingEvent } from "../../eventing/langy-conversation-state.projection.ts";
import { LangyConversationEventRepository } from "../langy-conversation-event.repository.ts";

/** The one read this repository takes: one conversation's own stream. */
type LangyConversationEventReads = Pick<EventReadSeat, "findAggregateEvents">;

const PROCESSING_EVENT_TYPES: ReadonlySet<unknown> = new Set(
  LANGY_CONVERSATION_PROCESSING_EVENT_TYPES,
);

/**
 * The conversation's event log, read through eventing's read seat: the api only sends on the
 * pipeline, so its event store refuses reads, and the panel's cards are read from the api.
 */
export class EventingLangyConversationEventRepository extends LangyConversationEventRepository {
  static create(deps: {
    eventReadSeat: LangyConversationEventReads;
  }): EventingLangyConversationEventRepository {
    return new EventingLangyConversationEventRepository(deps.eventReadSeat);
  }

  private constructor(private readonly eventReadSeat: LangyConversationEventReads) {
    super();
  }

  async getEventsOccurredSince({
    aggregateId,
    context,
    aggregateType,
    occurredAtFromMs,
  }: {
    aggregateId: string;
    context: { tenantId: TenantId };
    aggregateType: "langy_conversation";
    occurredAtFromMs: number;
  }): Promise<readonly LangyConversationProcessingEvent[]> {
    const events = await this.eventReadSeat.findAggregateEvents({
      tenantId: context.tenantId,
      aggregateType,
      aggregateId,
      ...(occurredAtFromMs > 0 ? { occurredAtFromMs } : {}),
    });
    return events
      .filter(isLangyConversationProcessingEvent)
      .filter((event) => event.occurredAt >= occurredAtFromMs);
  }
}

/** An event the langy_conversation aggregate declared, by its type; the log validated it. */
function isLangyConversationProcessingEvent(
  event: unknown,
): event is LangyConversationProcessingEvent {
  return (
    typeof event === "object" &&
    event !== null &&
    "type" in event &&
    PROCESSING_EVENT_TYPES.has(event.type)
  );
}
