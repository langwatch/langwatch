import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import { SIGN_UP_SCREENED_EVENT_TYPE } from "@langwatch/organization-contract";

import {
  RECORD_SIGN_UP_SCREENED_COMMAND_TYPE,
  type RecordSignUpScreenedCommandData,
  recordSignUpScreenedCommandDataSchema,
  SIGN_UP_SCREENED_EVENT_VERSION,
  SIGN_UP_SCREENING_AGGREGATE_TYPE,
  type SignUpScreenedEvent,
} from "./sign-up-screening.events.ts";

/**
 * Records one screening's verdict on its own aggregate, under the platform tenant since no tenant
 * exists before sign-up; the tenant stays out of the fact's data. A redelivery records nothing new.
 */
export class RecordSignUpScreenedCommand implements CommandHandler<
  Command<RecordSignUpScreenedCommandData>,
  SignUpScreenedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGN_UP_SCREENED_COMMAND_TYPE,
    recordSignUpScreenedCommandDataSchema,
    "Record a sign-up screening's verdict",
  );

  handle(command: Command<RecordSignUpScreenedCommandData>): SignUpScreenedEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpScreenedEvent>({
        aggregateType: SIGN_UP_SCREENING_AGGREGATE_TYPE,
        aggregateId: data.screeningId,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_SCREENED_EVENT_TYPE,
        version: SIGN_UP_SCREENED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.screeningId}:screened`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignUpScreenedCommandData): string {
    return payload.screeningId;
  }

  static getSpanAttributes(
    payload: RecordSignUpScreenedCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.sign_up_screening.id": payload.screeningId,
      "payload.sign_up_screening.decision": payload.decision,
    };
  }
}
