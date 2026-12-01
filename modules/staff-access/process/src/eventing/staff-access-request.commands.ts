import type { Command, CommandHandler } from "@langwatch/eventing";
import {
  createTenantId,
  defineCommandSchema,
  EventSchema,
  EventUtils,
  stripEnvelope,
  withCommandEnvelope,
} from "@langwatch/eventing";
import {
  STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE,
  staffAccessRequestChangedEventDataSchema,
} from "@langwatch/staff-access-contract";
import { z } from "zod";

export const STAFF_ACCESS_REQUEST_PIPELINE_NAME = "staff_access_request" as const;
export const STAFF_ACCESS_REQUEST_AGGREGATE_TYPE = "staff_access_request" as const;

const EVENT_VERSION = "2026-12-01" as const;

export const staffAccessRequestChangedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE),
  version: z.literal(EVENT_VERSION),
  data: staffAccessRequestChangedEventDataSchema,
});
export type StaffAccessRequestChangedEvent = z.infer<typeof staffAccessRequestChangedEventSchema>;

const commandDataSchema = withCommandEnvelope(staffAccessRequestChangedEventDataSchema);
export type RecordStaffAccessRequestChangedCommandData = z.infer<typeof commandDataSchema>;

/** Records one step of a request; one event per request and step, however often it is sent. */
export class RecordStaffAccessRequestChangedCommand implements CommandHandler<
  Command<RecordStaffAccessRequestChangedCommandData>,
  StaffAccessRequestChangedEvent
> {
  static readonly schema = defineCommandSchema(
    "lw.staff_access.record_request_changed",
    commandDataSchema,
    "Record that a staff access request moved on",
  );

  handle(
    command: Command<RecordStaffAccessRequestChangedCommandData>,
  ): StaffAccessRequestChangedEvent[] {
    const { occurredAt } = command.data;
    const data = { ...stripEnvelope(command.data), occurredAt };
    return [
      EventUtils.createEvent<StaffAccessRequestChangedEvent>({
        aggregateType: STAFF_ACCESS_REQUEST_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE,
        version: EVENT_VERSION,
        data,
        occurredAt,
        idempotencyKey: `${command.tenantId}:${data.requestId}:${data.change}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordStaffAccessRequestChangedCommandData): string {
    return payload.requestId;
  }
}
