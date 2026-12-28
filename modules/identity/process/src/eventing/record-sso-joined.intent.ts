import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventSchema, EventUtils } from "@langwatch/eventing";
import {
  RECORD_SSO_JOINED_COMMAND_TYPE,
  SSO_JOINED_EVENT_TYPE,
  SSO_JOINED_EVENT_VERSION,
  type SsoJoinedEventData,
  ssoJoinedEventDataSchema,
  USER_IDENTITY_AGGREGATE_TYPE,
} from "@langwatch/identity-contract";
import { z } from "zod";

export const ssoJoinedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SSO_JOINED_EVENT_TYPE),
  version: z.literal(SSO_JOINED_EVENT_VERSION),
  data: ssoJoinedEventDataSchema,
});
export type SsoJoinedEvent = z.infer<typeof ssoJoinedEventSchema>;

/** Records a join single sign-on made; one event per person and organization, however retried. */
export class RecordSsoJoinedCommand implements CommandHandler<
  Command<SsoJoinedEventData>,
  SsoJoinedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SSO_JOINED_COMMAND_TYPE,
    ssoJoinedEventDataSchema,
    "Record that single sign-on admitted a person to an organization",
  );

  handle(command: Command<SsoJoinedEventData>): SsoJoinedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<SsoJoinedEvent>({
        aggregateType: USER_IDENTITY_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: SSO_JOINED_EVENT_TYPE,
        version: SSO_JOINED_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.organizationId}:${data.userId}:sso_joined`,
      }),
    ];
  }

  static getAggregateId(payload: SsoJoinedEventData): string {
    return payload.userId;
  }
}
