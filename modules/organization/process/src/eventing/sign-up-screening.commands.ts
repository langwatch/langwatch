import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
  SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
} from "@langwatch/organization-contract";

import {
  ACCEPT_SIGN_UP_SCREENING_COMMAND_TYPE,
  type AcceptSignUpScreeningCommandData,
  acceptSignUpScreeningCommandDataSchema,
  RECORD_SIGN_UP_SCREENED_COMMAND_TYPE,
  RECORD_SIGN_UP_SCREENING_REFUSED_COMMAND_TYPE,
  RECORD_SIGN_UP_SCREENING_SWITCHED_OFF_COMMAND_TYPE,
  type RecordSignUpScreenedCommandData,
  recordSignUpScreenedCommandDataSchema,
  type RecordSignUpScreeningRefusedCommandData,
  recordSignUpScreeningRefusedCommandDataSchema,
  type RecordSignUpScreeningSwitchedOffCommandData,
  recordSignUpScreeningSwitchedOffCommandDataSchema,
  SIGN_UP_REVIEW_EVENT_VERSION,
  SIGN_UP_SCREENED_EVENT_VERSION,
  SIGN_UP_SCREENING_AGGREGATE_TYPE,
  SIGN_UP_SCREENING_REFUSED_EVENT_VERSION,
  type SignUpScreenedEvent,
  type SignUpScreeningAcceptedEvent,
  type SignUpScreeningRefusedEvent,
  type SignUpScreeningSwitchedOffEvent,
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

/** Staff accepted the screening; one fact per screening, however often Accept is pressed. */
export class AcceptSignUpScreeningCommand implements CommandHandler<
  Command<AcceptSignUpScreeningCommandData>,
  SignUpScreeningAcceptedEvent
> {
  static readonly schema = defineCommandSchema(
    ACCEPT_SIGN_UP_SCREENING_COMMAND_TYPE,
    acceptSignUpScreeningCommandDataSchema,
    "Accept a screened sign-up",
  );

  handle(command: Command<AcceptSignUpScreeningCommandData>): SignUpScreeningAcceptedEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpScreeningAcceptedEvent>({
        aggregateType: SIGN_UP_SCREENING_AGGREGATE_TYPE,
        aggregateId: data.screeningId,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
        version: SIGN_UP_REVIEW_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.screeningId}:accepted`,
      }),
    ];
  }

  static getAggregateId(payload: AcceptSignUpScreeningCommandData): string {
    return payload.screeningId;
  }

  static getSpanAttributes(
    payload: AcceptSignUpScreeningCommandData,
  ): Record<string, string | number | boolean> {
    return { "payload.sign_up_screening.id": payload.screeningId };
  }
}

/** The account was switched off while its screening was open; one fact per screening. */
export class RecordSignUpScreeningSwitchedOffCommand implements CommandHandler<
  Command<RecordSignUpScreeningSwitchedOffCommandData>,
  SignUpScreeningSwitchedOffEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGN_UP_SCREENING_SWITCHED_OFF_COMMAND_TYPE,
    recordSignUpScreeningSwitchedOffCommandDataSchema,
    "Record that a screened account was switched off",
  );

  handle(
    command: Command<RecordSignUpScreeningSwitchedOffCommandData>,
  ): SignUpScreeningSwitchedOffEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpScreeningSwitchedOffEvent>({
        aggregateType: SIGN_UP_SCREENING_AGGREGATE_TYPE,
        aggregateId: data.screeningId,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
        version: SIGN_UP_REVIEW_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.screeningId}:switched_off`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignUpScreeningSwitchedOffCommandData): string {
    return payload.screeningId;
  }

  static getSpanAttributes(
    payload: RecordSignUpScreeningSwitchedOffCommandData,
  ): Record<string, string | number | boolean> {
    return { "payload.sign_up_screening.id": payload.screeningId };
  }
}

/** In enforce, the screening refused a founder's company: switch the account off; one fact. */
export class RecordSignUpScreeningRefusedCommand implements CommandHandler<
  Command<RecordSignUpScreeningRefusedCommandData>,
  SignUpScreeningRefusedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGN_UP_SCREENING_REFUSED_COMMAND_TYPE,
    recordSignUpScreeningRefusedCommandDataSchema,
    "Record that the screening refused a founder's company",
  );

  handle(command: Command<RecordSignUpScreeningRefusedCommandData>): SignUpScreeningRefusedEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpScreeningRefusedEvent>({
        aggregateType: SIGN_UP_SCREENING_AGGREGATE_TYPE,
        aggregateId: data.screeningId,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
        version: SIGN_UP_SCREENING_REFUSED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.screeningId}:refused`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignUpScreeningRefusedCommandData): string {
    return payload.screeningId;
  }

  static getSpanAttributes(
    payload: RecordSignUpScreeningRefusedCommandData,
  ): Record<string, string | number | boolean> {
    return { "payload.sign_up_screening.id": payload.screeningId };
  }
}
