import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import {
  ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
  ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_VERSION,
} from "@langwatch/organization-contract";

import {
  INBOX_CLAIM_AGGREGATE_TYPE,
  type InboxClaimRefusedEvent,
  REFUSE_INBOX_CLAIM_COMMAND_TYPE,
  type RefuseInboxClaimCommandData,
  refuseInboxClaimCommandDataSchema,
} from "./inbox-claim.events.ts";

/**
 * Records that an account lost its inbox to an older one (ADR-221 v11). The aggregate is the
 * refused account, and its id is the idempotency key, so a repeat reads back as one refusal.
 */
export class RefuseInboxClaimCommand implements CommandHandler<
  Command<RefuseInboxClaimCommandData>,
  InboxClaimRefusedEvent
> {
  static readonly schema = defineCommandSchema(
    REFUSE_INBOX_CLAIM_COMMAND_TYPE,
    refuseInboxClaimCommandDataSchema,
    "Record that an account was created on an inbox an older account holds",
  );

  async handle(command: Command<RefuseInboxClaimCommandData>): Promise<InboxClaimRefusedEvent[]> {
    const data = command.data;
    return [
      EventUtils.createEvent<InboxClaimRefusedEvent>({
        aggregateType: INBOX_CLAIM_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
        version: ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `inbox_claim_refused:${data.userId}`,
      }),
    ];
  }

  static getAggregateId(payload: RefuseInboxClaimCommandData): string {
    return payload.userId;
  }

  static getSpanAttributes(
    payload: RefuseInboxClaimCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.user.id": payload.userId,
      "payload.inbox_claim.holder_user_id": payload.holderUserId,
    };
  }
}
