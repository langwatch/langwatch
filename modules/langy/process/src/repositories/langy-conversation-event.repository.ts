import type { TenantId } from "@langwatch/eventing";

import type { LangyConversationProcessingEvent } from "../eventing/langy-conversation-state.projection.ts";

/**
 * A conversation's own events, which the panel reads its waiting cards and turn tail from.
 * Spec: specs/langy/langy-delete-confirmation.feature.
 */
export abstract class LangyConversationEventRepository {
  /** The conversation's events that occurred at or after the instant, oldest first. */
  abstract getEventsOccurredSince(input: {
    aggregateId: string;
    context: { tenantId: TenantId };
    aggregateType: "langy_conversation";
    occurredAtFromMs: number;
  }): Promise<readonly LangyConversationProcessingEvent[]>;
}
