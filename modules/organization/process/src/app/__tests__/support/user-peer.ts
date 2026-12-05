/**
 * The real user module as organization's `users` peer: its own services over its memory
 * repositories, or over a Prisma client (a database that cannot be reached fails a read for real).
 */
import { randomBytes } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import { EventSourcing, type EventReadSeat } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApp } from "@langwatch/process";
import {
  aesEncryption,
  memoryObjectStorage,
  memoryStores,
  type StoresMemberSource,
} from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { UserApi } from "@langwatch/user-contract";
import { userProcessModule } from "@langwatch/user-process";

/** The user module booted alone; organization is a peer it never asks for a profile read. */
export async function bootUsers({ prisma }: { prisma?: PrismaClient } = {}) {
  const runtime = await createApp({ role: "api" })
    .withModules([userProcessModule])
    .withStores(prisma ? liveStores({ prisma }) : memoryStores())
    .withEventing(
      new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        executionTarget: "api",
        consumersEnabled: false,
        processManagerMode: "producer-only",
      }),
    )
    .withConfig({
      user: {
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
      },
    })
    .provide({
      auth: createApiFixture({}, "AuthApi"),
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      notification: createApiFixture<NotificationService>({}, "NotificationService"),
      organization: createApiFixture<OrganizationApi>({}, "OrganizationApi"),
      "stored-object": createApiFixture({}, "StoredObjectApi"),
    })
    .boot();
  return { users: runtime.service(UserApi), stop: () => runtime.stop() };
}

function liveStores({ prisma }: { prisma: PrismaClient }): StoresMemberSource {
  const members: Record<string, unknown> = {
    prisma,
    encryption: aesEncryption(randomBytes(32)),
    redis: memoryRedisDouble(),
    clickhouse: clickHouseQueryClientDouble(),
    objectStorage: memoryObjectStorage(),
    eventReadSeat: createApiFixture<EventReadSeat>({}, "eventReadSeat (unread here)"),
  };
  return { tier: "live", order: Object.keys(members), read: (name) => members[name] };
}
