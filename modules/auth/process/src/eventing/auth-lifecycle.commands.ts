import {
  APP_PAGE_OPENED_EVENT_TYPE,
  SESSION_RENEWED_EVENT_TYPE,
  SESSION_STARTED_EVENT_TYPE,
  SIGN_UP_BLOCKED_EVENT_TYPE,
  SIGN_UP_BLOCKED_EVENT_VERSION,
  SIGNED_UP_EVENT_TYPE,
  SSO_AUTO_ADDED_EVENT_TYPE,
} from "@langwatch/auth-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";

import {
  type AppPageOpenedEvent,
  AUTH_LIFECYCLE_EVENT_VERSION,
  AUTH_USER_AGGREGATE_TYPE,
  RECORD_APP_PAGE_OPENED_COMMAND_TYPE,
  RECORD_SESSION_RENEWED_COMMAND_TYPE,
  RECORD_SESSION_STARTED_COMMAND_TYPE,
  RECORD_SIGN_UP_BLOCKED_COMMAND_TYPE,
  RECORD_SIGNED_UP_COMMAND_TYPE,
  RECORD_SSO_AUTO_ADDED_COMMAND_TYPE,
  type RecordAppPageOpenedCommandData,
  recordAppPageOpenedCommandDataSchema,
  type RecordSessionRenewedCommandData,
  recordSessionRenewedCommandDataSchema,
  type RecordSessionStartedCommandData,
  recordSessionStartedCommandDataSchema,
  type RecordSignUpBlockedCommandData,
  recordSignUpBlockedCommandDataSchema,
  type RecordSignedUpCommandData,
  recordSignedUpCommandDataSchema,
  type RecordSsoAutoAddedCommandData,
  recordSsoAutoAddedCommandDataSchema,
  type SessionRenewedEvent,
  type SessionStartedEvent,
  type SignUpBlockedEvent,
  type SignedUpEvent,
  type SsoAutoAddedEvent,
} from "./auth-lifecycle.events.ts";

/** Records a minted session; each mint is its own event. */
export class RecordSessionStartedCommand implements CommandHandler<
  Command<RecordSessionStartedCommandData>,
  SessionStartedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SESSION_STARTED_COMMAND_TYPE,
    recordSessionStartedCommandDataSchema,
    "Record that a member of an organization started a session",
  );

  handle(command: Command<RecordSessionStartedCommandData>): SessionStartedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<SessionStartedEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: SESSION_STARTED_EVENT_TYPE,
        version: AUTH_LIFECYCLE_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.userId}:session_started:${data.occurredAt}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSessionStartedCommandData): string {
    return payload.userId;
  }
}

/** Records a session renewed on use; each renewal is its own event. */
export class RecordSessionRenewedCommand implements CommandHandler<
  Command<RecordSessionRenewedCommandData>,
  SessionRenewedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SESSION_RENEWED_COMMAND_TYPE,
    recordSessionRenewedCommandDataSchema,
    "Record that a member of an organization used a session Better Auth renewed",
  );

  handle(command: Command<RecordSessionRenewedCommandData>): SessionRenewedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<SessionRenewedEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: SESSION_RENEWED_EVENT_TYPE,
        version: AUTH_LIFECYCLE_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.userId}:session_renewed:${data.occurredAt}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSessionRenewedCommandData): string {
    return payload.userId;
  }
}

/** Records a domain auto-join; one event per person and organization. */
export class RecordSsoAutoAddedCommand implements CommandHandler<
  Command<RecordSsoAutoAddedCommandData>,
  SsoAutoAddedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SSO_AUTO_ADDED_COMMAND_TYPE,
    recordSsoAutoAddedCommandDataSchema,
    "Record that a new person joined an organization through its email domain",
  );

  handle(command: Command<RecordSsoAutoAddedCommandData>): SsoAutoAddedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<SsoAutoAddedEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: SSO_AUTO_ADDED_EVENT_TYPE,
        version: AUTH_LIFECYCLE_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.organizationId}:${data.userId}:sso_auto_added`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSsoAutoAddedCommandData): string {
    return payload.userId;
  }
}

/** Records a person's sign-up; once per person, however often it is reported. */
export class RecordSignedUpCommand implements CommandHandler<
  Command<RecordSignedUpCommandData>,
  SignedUpEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGNED_UP_COMMAND_TYPE,
    recordSignedUpCommandDataSchema,
    "Record that a new person signed up",
  );

  handle(command: Command<RecordSignedUpCommandData>): SignedUpEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<SignedUpEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: SIGNED_UP_EVENT_TYPE,
        version: AUTH_LIFECYCLE_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.userId}:signed_up`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignedUpCommandData): string {
    return payload.userId;
  }
}

const HOUR_MILLISECONDS = 60 * 60 * 1000;

/** Records a page open; at most one event per person and page per UTC hour, whatever the client. */
export class RecordAppPageOpenedCommand implements CommandHandler<
  Command<RecordAppPageOpenedCommandData>,
  AppPageOpenedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_APP_PAGE_OPENED_COMMAND_TYPE,
    recordAppPageOpenedCommandDataSchema,
    "Record that a person opened an app page in the browser",
  );

  handle(command: Command<RecordAppPageOpenedCommandData>): AppPageOpenedEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<AppPageOpenedEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.userId,
        tenantId: createTenantId(command.tenantId),
        type: APP_PAGE_OPENED_EVENT_TYPE,
        version: AUTH_LIFECYCLE_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.userId}:app_page_opened:${data.page}:${Math.floor(data.occurredAt / HOUR_MILLISECONDS)}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordAppPageOpenedCommandData): string {
    return payload.userId;
  }
}

/** Records a sign-up auth refused as abuse; one event per `blockId`, however often it is sent. */
export class RecordSignUpBlockedCommand implements CommandHandler<
  Command<RecordSignUpBlockedCommandData>,
  SignUpBlockedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SIGN_UP_BLOCKED_COMMAND_TYPE,
    recordSignUpBlockedCommandDataSchema,
    "Record that auth refused a sign-up as abuse",
  );

  handle(command: Command<RecordSignUpBlockedCommandData>): SignUpBlockedEvent[] {
    const { tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<SignUpBlockedEvent>({
        aggregateType: AUTH_USER_AGGREGATE_TYPE,
        aggregateId: data.blockId,
        tenantId: createTenantId(tenantId),
        type: SIGN_UP_BLOCKED_EVENT_TYPE,
        version: SIGN_UP_BLOCKED_EVENT_VERSION,
        data,
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.blockId}:sign_up_blocked`,
      }),
    ];
  }

  static getAggregateId(payload: RecordSignUpBlockedCommandData): string {
    return payload.blockId;
  }
}
