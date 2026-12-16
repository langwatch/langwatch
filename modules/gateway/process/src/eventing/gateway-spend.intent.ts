import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventSchema, EventUtils } from "@langwatch/eventing";
import {
  GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
  GATEWAY_SPEND_FAILED_EVENT_TYPE,
  GATEWAY_SPEND_SETTLED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import { z } from "zod";

import type { GatewayErasedSpendService } from "../features/spend/services/gateway-erased-spend.service.ts";
import {
  ADMIT_SPEND_COMMAND_TYPE,
  type AdmitSpendCommandData,
  admitSpendCommandDataSchema,
  CONFIRM_SPEND_COMMAND_TYPE,
  type ConfirmSpendCommandData,
  confirmSpendCommandDataSchema,
  FAIL_SPEND_COMMAND_TYPE,
  type FailSpendCommandData,
  failSpendCommandDataSchema,
  GATEWAY_SPEND_AGGREGATE_TYPE,
  GATEWAY_SPEND_EVENT_VERSION_LATEST,
  SETTLE_SPEND_COMMAND_TYPE,
  type SettleSpendCommandData,
  settleSpendCommandDataSchema,
} from "./gateway-spend-commands.process.ts";

/** Clears what an event may not hold about its caller; absent where no command is handled. */
export type ErasedSpendCaller = Pick<
  GatewayErasedSpendService,
  "withoutErasedCaller" | "outcomeWithoutErasedCaller"
>;

/**
 * One event per (tenant, request, lifecycle step): a redelivered or double-posted command reuses
 * the same idempotency key and the store drops the duplicate, so at-least-once emission can
 * never double a request.
 */

function idempotencyKey({
  tenantId,
  gatewayRequestId,
  step,
}: {
  tenantId: string;
  gatewayRequestId: string;
  step: string;
}): string {
  return `${tenantId}:${gatewayRequestId}:${step}`;
}

export class AdmitSpendCommand implements CommandHandler<
  Command<AdmitSpendCommandData>,
  GatewaySpendAdmittedEvent
> {
  static readonly schema = defineCommandSchema(
    ADMIT_SPEND_COMMAND_TYPE,
    admitSpendCommandDataSchema,
    "Record a gateway request's admission, before any provider outcome",
  );

  constructor(private readonly erasedSpend?: ErasedSpendCaller) {}

  async handle(command: Command<AdmitSpendCommandData>): Promise<GatewaySpendAdmittedEvent[]> {
    const data = (await this.erasedSpend?.withoutErasedCaller(command.data)) ?? command.data;
    return [
      EventUtils.createEvent<GatewaySpendAdmittedEvent>({
        aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
        aggregateId: data.gateway_request_id,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
        version: GATEWAY_SPEND_EVENT_VERSION_LATEST,
        data,
        metadata: {},
        occurredAt: data.occurred_at,
        idempotencyKey: idempotencyKey({
          tenantId: command.tenantId,
          gatewayRequestId: data.gateway_request_id,
          step: "admitted",
        }),
      }),
    ];
  }

  static getAggregateId(payload: AdmitSpendCommandData): string {
    return payload.gateway_request_id;
  }

  static getSpanAttributes(
    payload: AdmitSpendCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.gateway_spend.request_id": payload.gateway_request_id,
      "payload.gateway_spend.virtual_key_id": payload.virtual_key_id,
      "payload.gateway_spend.model": payload.model,
    };
  }
}

export class ConfirmSpendCommand implements CommandHandler<
  Command<ConfirmSpendCommandData>,
  GatewaySpendConfirmedEvent
> {
  static readonly schema = defineCommandSchema(
    CONFIRM_SPEND_COMMAND_TYPE,
    confirmSpendCommandDataSchema,
    "Record a gateway request's provider outcome with usage quantities",
  );

  constructor(private readonly erasedSpend?: ErasedSpendCaller) {}

  async handle(command: Command<ConfirmSpendCommandData>): Promise<GatewaySpendConfirmedEvent[]> {
    const data =
      (await this.erasedSpend?.outcomeWithoutErasedCaller({
        status: "confirmed",
        data: command.data,
      })) ?? command.data;
    return [
      EventUtils.createEvent<GatewaySpendConfirmedEvent>({
        aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
        aggregateId: data.gateway_request_id,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
        version: GATEWAY_SPEND_EVENT_VERSION_LATEST,
        data,
        metadata: {},
        occurredAt: data.occurred_at,
        idempotencyKey: idempotencyKey({
          tenantId: command.tenantId,
          gatewayRequestId: data.gateway_request_id,
          step: "confirmed",
        }),
      }),
    ];
  }

  static getAggregateId(payload: ConfirmSpendCommandData): string {
    return payload.gateway_request_id;
  }

  static getSpanAttributes(
    payload: ConfirmSpendCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.gateway_spend.request_id": payload.gateway_request_id,
      "payload.gateway_spend.input_tokens": payload.usage.input_tokens,
      "payload.gateway_spend.output_tokens": payload.usage.output_tokens,
    };
  }
}

export class FailSpendCommand implements CommandHandler<
  Command<FailSpendCommandData>,
  GatewaySpendFailedEvent
> {
  static readonly schema = defineCommandSchema(
    FAIL_SPEND_COMMAND_TYPE,
    failSpendCommandDataSchema,
    "Record a gateway request's failure with its full error class",
  );

  constructor(private readonly erasedSpend?: ErasedSpendCaller) {}

  async handle(command: Command<FailSpendCommandData>): Promise<GatewaySpendFailedEvent[]> {
    const data =
      (await this.erasedSpend?.outcomeWithoutErasedCaller({
        status: "failed",
        data: command.data,
      })) ?? command.data;
    return [
      EventUtils.createEvent<GatewaySpendFailedEvent>({
        aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
        aggregateId: data.gateway_request_id,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_SPEND_FAILED_EVENT_TYPE,
        version: GATEWAY_SPEND_EVENT_VERSION_LATEST,
        data,
        metadata: {},
        occurredAt: data.occurred_at,
        idempotencyKey: idempotencyKey({
          tenantId: command.tenantId,
          gatewayRequestId: data.gateway_request_id,
          step: "failed",
        }),
      }),
    ];
  }

  static getAggregateId(payload: FailSpendCommandData): string {
    return payload.gateway_request_id;
  }

  static getSpanAttributes(
    payload: FailSpendCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.gateway_spend.request_id": payload.gateway_request_id,
      "payload.gateway_spend.error_type": payload.error.type,
    };
  }
}

export class SettleSpendCommand implements CommandHandler<
  Command<SettleSpendCommandData>,
  GatewaySpendSettledEvent
> {
  static readonly schema = defineCommandSchema(
    SETTLE_SPEND_COMMAND_TYPE,
    settleSpendCommandDataSchema,
    "Settle an admitted request whose confirmation never arrived",
  );

  constructor(private readonly erasedSpend?: ErasedSpendCaller) {}

  async handle(command: Command<SettleSpendCommandData>): Promise<GatewaySpendSettledEvent[]> {
    const data = (await this.erasedSpend?.withoutErasedCaller(command.data)) ?? command.data;
    return [
      EventUtils.createEvent<GatewaySpendSettledEvent>({
        aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
        aggregateId: data.gateway_request_id,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_SPEND_SETTLED_EVENT_TYPE,
        version: GATEWAY_SPEND_EVENT_VERSION_LATEST,
        data,
        metadata: {},
        occurredAt: data.occurred_at,
        idempotencyKey: idempotencyKey({
          tenantId: command.tenantId,
          gatewayRequestId: data.gateway_request_id,
          step: "settled",
        }),
      }),
    ];
  }

  static getAggregateId(payload: SettleSpendCommandData): string {
    return payload.gateway_request_id;
  }

  static getSpanAttributes(
    payload: SettleSpendCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.gateway_spend.request_id": payload.gateway_request_id,
      "payload.gateway_spend.settle_reason": payload.reason,
    };
  }
}

/**
 * The envelope is the framework's, not this feature's: a hand-written z.object here disagreed
 * with @langwatch/eventing's shape, so every event type below failed the Event constraint the
 * pipeline and handlers declare.
 */
const eventEnvelope = z.object({
  ...EventSchema.shape,
  version: z.literal(GATEWAY_SPEND_EVENT_VERSION_LATEST),
});

export const gatewaySpendAdmittedEventSchema = z.object({
  ...eventEnvelope.shape,
  type: z.literal(GATEWAY_SPEND_ADMITTED_EVENT_TYPE),
  data: admitSpendCommandDataSchema,
});
export type GatewaySpendAdmittedEvent = z.infer<typeof gatewaySpendAdmittedEventSchema>;

export const gatewaySpendConfirmedEventSchema = z.object({
  ...eventEnvelope.shape,
  type: z.literal(GATEWAY_SPEND_CONFIRMED_EVENT_TYPE),
  data: confirmSpendCommandDataSchema,
});
export type GatewaySpendConfirmedEvent = z.infer<typeof gatewaySpendConfirmedEventSchema>;

export const gatewaySpendFailedEventSchema = z.object({
  ...eventEnvelope.shape,
  type: z.literal(GATEWAY_SPEND_FAILED_EVENT_TYPE),
  data: failSpendCommandDataSchema,
});
export type GatewaySpendFailedEvent = z.infer<typeof gatewaySpendFailedEventSchema>;

export const gatewaySpendSettledEventSchema = z.object({
  ...eventEnvelope.shape,
  type: z.literal(GATEWAY_SPEND_SETTLED_EVENT_TYPE),
  data: settleSpendCommandDataSchema,
});
export type GatewaySpendSettledEvent = z.infer<typeof gatewaySpendSettledEventSchema>;

/**
 * Every event the spend pipeline folds and its process manager wakes on. Declared here since the
 * pipeline, process manager and fold projection each need it and none can resolve it.
 */
export type GatewaySpendProcessingEvent =
  | GatewaySpendAdmittedEvent
  | GatewaySpendConfirmedEvent
  | GatewaySpendFailedEvent
  | GatewaySpendSettledEvent;
