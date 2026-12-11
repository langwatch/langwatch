import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import {
  SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE,
  SIGN_UP_CARD_EVENT_RECORDED_EVENT_VERSION,
} from "@langwatch/organization-contract";

import {
  RECORD_SIGN_UP_CARD_EVENT_COMMAND_TYPE,
  type RecordSignUpCardEventCommandData,
  recordSignUpCardEventCommandDataSchema,
  SIGN_UP_CARD_AGGREGATE_TYPE,
  type SignUpCardEventRecordedEvent,
} from "./sign-up-card.events.ts";

/**
 * Records one sign-up event on its person's card (ADR-228). The event key is the idempotency
 * key; the store collapses duplicates on read only, so the card lane skips keys it folded.
 */
export class RecordSignUpCardEventCommand implements CommandHandler<
  Command<RecordSignUpCardEventCommandData>,
  SignUpCardEventRecordedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGN_UP_CARD_EVENT_COMMAND_TYPE,
    recordSignUpCardEventCommandDataSchema,
    "Record one sign-up event on its person's #new-signups card",
  );

  handle(command: Command<RecordSignUpCardEventCommandData>): SignUpCardEventRecordedEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpCardEventRecordedEvent>({
        aggregateType: SIGN_UP_CARD_AGGREGATE_TYPE,
        aggregateId: data.cardKey,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE,
        version: SIGN_UP_CARD_EVENT_RECORDED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `sign_up_card:${data.cardKey}:${data.eventKey}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignUpCardEventCommandData): string {
    return payload.cardKey;
  }

  static getSpanAttributes(
    payload: RecordSignUpCardEventCommandData,
  ): Record<string, string | number | boolean> {
    return { "payload.sign_up_card.kind": payload.kind };
  }
}
