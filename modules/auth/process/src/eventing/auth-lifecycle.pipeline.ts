import type { AuthApi } from "@langwatch/auth-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import {
  ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE,
  ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  organizationMemberDisabledEventDataSchema,
  organizationMemberRemovedEventDataSchema,
} from "@langwatch/organization-contract";
import { USER_ERASED_EVENT_TYPE, userErasedEventDataSchema } from "@langwatch/user-contract";

import type { AuthModule } from "../app/auth.app.ts";
import type { AuthRepositories } from "../repositories/auth.repositories.ts";
import {
  RecordAppPageOpenedCommand,
  RecordSessionRenewedCommand,
  RecordSessionStartedCommand,
  RecordSignedUpCommand,
  RecordSignUpBlockedCommand,
  RecordSsoAutoAddedCommand,
} from "./auth-lifecycle.commands.ts";
import {
  appPageOpenedEventSchema,
  AUTH_LIFECYCLE_PIPELINE_NAME,
  AUTH_USER_AGGREGATE_TYPE,
  sessionRenewedEventSchema,
  sessionStartedEventSchema,
  signedUpEventSchema,
  signUpBlockedEventSchema,
  ssoAutoAddedEventSchema,
} from "./auth-lifecycle.events.ts";

function lifecycleCommands() {
  return definePipeline({
    name: AUTH_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: AUTH_USER_AGGREGATE_TYPE }),
  })
    .withEvents([
      sessionStartedEventSchema,
      ssoAutoAddedEventSchema,
      signedUpEventSchema,
      appPageOpenedEventSchema,
      signUpBlockedEventSchema,
      sessionRenewedEventSchema,
    ])
    .withCommand("recordSessionStarted", RecordSessionStartedCommand)
    .withCommand("recordSsoAutoAdded", RecordSsoAutoAddedCommand)
    .withCommand("recordSignedUp", RecordSignedUpCommand)
    .withCommand("recordAppPageOpened", RecordAppPageOpenedCommand)
    .withCommand("recordSignUpBlocked", RecordSignUpBlockedCommand)
    .withCommand("recordSessionRenewed", RecordSessionRenewedCommand);
}

export type AuthLifecycleDefinition = ReturnType<ReturnType<typeof lifecycleCommands>["build"]>;

const memberDisabledKeyOf = organizationMemberDisabledEventDataSchema.pick({
  userId: true,
  occurredAt: true,
});
const memberRemovedKeyOf = organizationMemberRemovedEventDataSchema.pick({
  userId: true,
  occurredAt: true,
});

/**
 * auth_lifecycle records; peers (nurturing) react to its events from their own side (§9). A seat
 * organization took away or removed, and an account user erased, end the person's sessions and
 * cached copies here (R7, D-A1U-6, ADR-210); user's former lane drains through the alias.
 */
export function buildAuthLifecyclePipeline(deps: {
  sessions: Pick<AuthApi, "revokeAllBrowserSessions">;
}): AuthLifecycleDefinition {
  return (
    lifecycleCommands()
      // The revoke ends whatever sessions exist, so a redelivery finds none left to end.
      .withPeerSubscriber("revokeDisabledMemberSessions", {
        eventType: ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE,
        data: organizationMemberDisabledEventDataSchema,
        options: {
          deduplication: {
            makeId: (event) => {
              const { userId, occurredAt } = memberDisabledKeyOf.parse(event.data);
              return `user-member-disabled:${event.tenantId}:${String(event.aggregateId)}:${userId}:${occurredAt}`;
            },
            ttlMs: 60_000,
          },
        },
        handle: ({ userId }) => deps.sessions.revokeAllBrowserSessions({ userId }),
      })
      .withPeerSubscriber("revokeRemovedMemberSessions", {
        eventType: ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
        data: organizationMemberRemovedEventDataSchema,
        options: {
          deduplication: {
            makeId: (event) => {
              const { userId, occurredAt } = memberRemovedKeyOf.parse(event.data);
              return `user-member-removed:${event.tenantId}:${String(event.aggregateId)}:${userId}:${occurredAt}`;
            },
            ttlMs: 60_000,
          },
        },
        handle: ({ userId }) => deps.sessions.revokeAllBrowserSessions({ userId }),
      })
      // The rows went with the account; the revoke still walks the cache's own session index.
      .withPeerSubscriber("clearErasedPersonSessions", {
        eventType: USER_ERASED_EVENT_TYPE,
        data: userErasedEventDataSchema,
        handle: ({ userId }) => deps.sessions.revokeAllBrowserSessions({ userId }),
      })
      .withLaneAliases([
        {
          from: "global:subscriber:user_lifecycle.revokeDisabledMemberSessions",
          to: { jobType: "subscriber", lane: "revokeDisabledMemberSessions" },
        },
      ])
      .build()
  );
}

export const authLifecycleEventing = defineEventingModule({
  pipeline: AUTH_LIFECYCLE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<AuthRepositories, AuthModule>) => app.lifecyclePipeline(),
  connect: ({ app, commands }) => app.connectLifecycle(commands),
});
