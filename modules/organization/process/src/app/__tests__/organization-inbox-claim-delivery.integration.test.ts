/**
 * @vitest-environment node
 * One account per inbox after the fact (ADR-221 v11): an installed worker hears user's created
 * facts and deactivates the newer of two accounts on one inbox, through user's own API, on the
 * in-memory queue and on the real group queue over Redis. Stores are memory twins, peers fixtures.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import { randomUUID } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { NotificationService } from "@langwatch/notification-contract";
import { ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { UserApi } from "@langwatch/user-contract";
import { userProcessModule } from "@langwatch/user-process";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { INBOX_CLAIM_AGGREGATE_TYPE } from "../../eventing/inbox-claim.events.ts";
import {
  INBOX_CLAIM_DEACTIVATE_MAX_ATTEMPTS,
  INBOX_CLAIM_PROCESS_NAME,
} from "../../eventing/inbox-claim.process.ts";
import { organizationProcessModule } from "../../organization.module.ts";

const roomyPlan: Plan = {
  planSource: "free",
  type: "free",
  name: "Free",
  free: true,
  maxMembers: 1_000_000,
  maxMembersLite: 1_000_000,
  maxMembersDeveloper: 0,
  maxMessagesPerMonth: 1_000_000,
  canPublish: true,
  prices: { USD: 0, EUR: 0 },
};

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const QUEUE_PREFIX = "test/inbox-claim";
/** Each scenario ends inside this, so a chain that never settles fails rather than hangs. */
const SCENARIO_MS = 30_000;

type QueueFactory = NonNullable<ConstructorParameters<typeof EventSourcing>[0]>["queueFactory"];

/** A Cloud worker running organization and user together, consumers on. */
function worker({ queueFactory }: { queueFactory: QueueFactory }) {
  const stores = memoryStores();
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: stores.processStore,
    executionTarget: "worker",
    consumersEnabled: true,
    ...(queueFactory
      ? { queueFactory, queueName: `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}` }
      : {}),
  });
  const operators: string[] = [];
  const secrets = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const app = createApp({
    role: "worker",
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
  })
    .withModules([organizationProcessModule, userProcessModule])
    .withStores(stores)
    .withEventing(eventing)
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        slackApiBase: "https://slack.com/api",
        signUp: {
          mode: "open",
          allowedDomains: [],
          adminEmails: [],
          disposableEmails: "allow",
          restrictEmailAliases: false,
          screening: undefined,
          screeningModel: undefined,
          screeningPromptProject: undefined,
          companySeriesWindowHours: 48,
          companySeriesMinMatches: 2,
          runnerGate: true,
          slackChannelId: undefined,
        },
        publicBaseUrl: undefined,
        gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
        isSaas: true,
      },
      user: {
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
      },
    })
    .provide({
      authz: createApiFixture<AuthzApi>({
        findPermissionsBeyondCaller: async () => [],
        listPlatformOperators: async () =>
          operators.map((userId) => ({
            grantId: `grant_${userId}`,
            userId,
            grantedAt: nowInstant(),
          })),
      }),
      billing: createApiFixture<BillingApi>(),
      entitlement: createApiFixture<EntitlementApi>({
        getActivePlan: async () => roomyPlan,
        requestBound: async () => 100,
      }),
      identity: createApiFixture(),
      notification: createApiFixture<NotificationService>(),
      role: createApiFixture(),
      auth: createApiFixture(),
      "stored-object": createApiFixture(),
      licensing: createApiFixture<LicensingApi>(),
    });
  const refusalsOf = (userId: string) =>
    eventStore.getEvents({
      aggregateId: userId,
      context: { tenantId: createTenantId(userId) },
      aggregateType: INBOX_CLAIM_AGGREGATE_TYPE,
    });
  const deactivationsOf = (userId: string) =>
    stores.processStore.findMessagesByRef({
      ref: { processName: INBOX_CLAIM_PROCESS_NAME, projectId: userId, processKey: userId },
    });
  return { app, operators, refusalsOf, deactivationsOf };
}

const refusal = ({ userId, holderUserId }: { userId: string; holderUserId: string }) =>
  expect.objectContaining({
    type: ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
    data: {
      tenantId: userId,
      userId,
      holderUserId,
      domain: "mailbox.example",
      occurredAt: expect.any(Number),
    },
  });

/** The same scenarios on whichever queue the worker stages its jobs to. */
function scenarios({ queueFactory }: { queueFactory: () => QueueFactory }) {
  describe("when two accounts on one inbox are created before either created fact is handled", () => {
    /** @scenario "Two accounts created at the same moment on one inbox leave exactly one active" */
    it(
      "leaves the older account active and deactivates the newer one",
      async () => {
        const { app, refusalsOf } = worker({ queueFactory: queueFactory() });
        const runtime = await app.boot();
        try {
          const users = runtime.service(UserApi);
          await users.create({ name: "Sam", email: "sam@mailbox.example" });
          await users.create({ name: "Sam", email: "sam+trial@mailbox.example" });
          const [older, newer] = await users.findInboxHolders({ inbox: "sam@mailbox.example" });
          if (!older || !newer) throw new Error("both accounts should hold the inbox");

          await runtime.start();

          await vi.waitFor(
            async () =>
              expect((await users.findById({ id: newer.userId }))?.deactivatedAt).toBeInstanceOf(
                Date,
              ),
            { timeout: 10_000 },
          );
          expect((await users.findById({ id: older.userId }))?.deactivatedAt).toBeNull();
          expect(await refusalsOf(newer.userId)).toEqual([
            refusal({ userId: newer.userId, holderUserId: older.userId }),
          ]);
          expect(await refusalsOf(older.userId)).toEqual([]);
        } finally {
          await runtime.stop();
        }
      },
      SCENARIO_MS,
    );
  });

  describe("when an account is created on an inbox an older account holds", () => {
    /** @scenario "An account created on an inbox an older account holds is deactivated" */
    it(
      "deactivates the new account and leaves the older one active",
      async () => {
        const { app, refusalsOf } = worker({ queueFactory: queueFactory() });
        const runtime = await app.boot();
        try {
          await runtime.start();
          const users = runtime.service(UserApi);
          const sam = await users.create({ name: "Sam", email: "sam@mailbox.example" });
          await new Promise((resolve) => setTimeout(resolve, 5));
          const trial = await users.create({ name: "Sam", email: "sam+trial@mailbox.example" });

          await vi.waitFor(
            async () =>
              expect((await users.findById({ id: trial.id }))?.deactivatedAt).toBeInstanceOf(Date),
            { timeout: 10_000 },
          );
          expect((await users.findById({ id: sam.id }))?.deactivatedAt).toBeNull();
          expect(await refusalsOf(trial.id)).toEqual([
            refusal({ userId: trial.id, holderUserId: sam.id }),
          ]);
        } finally {
          await runtime.stop();
        }
      },
      SCENARIO_MS,
    );
  });
}

describe("given an installed Cloud worker running organization and user", () => {
  describe("and its jobs on the in-memory queue", () => {
    scenarios({ queueFactory: () => undefined });

    describe("when user refuses to deactivate the newer account, its last active operator", () => {
      /** @scenario "A deactivation user refuses is retired, never retried without end" */
      it(
        "retires the deactivation within its bounded attempts and leaves the account active",
        async () => {
          const { app, operators, deactivationsOf } = worker({ queueFactory: undefined });
          const runtime = await app.boot();
          try {
            const users = runtime.service(UserApi);
            await users.create({ name: "Sam", email: "sam@mailbox.example" });
            await users.create({ name: "Sam", email: "sam+trial@mailbox.example" });
            const [, newer] = await users.findInboxHolders({ inbox: "sam@mailbox.example" });
            if (!newer) throw new Error("both accounts should hold the inbox");
            operators.push(newer.userId);

            await runtime.start();

            await vi.waitFor(
              async () =>
                expect(await deactivationsOf(newer.userId)).toEqual([
                  expect.objectContaining({ status: "dead", attempts: expect.any(Number) }),
                ]),
              { timeout: SCENARIO_MS - 5_000, interval: 500 },
            );
            const [retired] = await deactivationsOf(newer.userId);
            // User's refusal will not change, so the outbox retires it at once, below the bound.
            expect(retired?.attempts).toBeLessThanOrEqual(INBOX_CLAIM_DEACTIVATE_MAX_ATTEMPTS);
            expect((await users.findById({ id: newer.userId }))?.deactivatedAt).toBeNull();
          } finally {
            await runtime.stop();
          }
        },
        SCENARIO_MS,
      );
    });
  });

  describe.skipIf(!redisUrl)("and its jobs on the group queue over Redis", () => {
    let redis: RedisConnection;

    beforeAll(() => {
      redis = new RedisConnectionService().connect({
        url: redisUrl,
        clusterEndpoints: undefined,
        dbIndex: undefined,
      })!;
    });

    afterEach(async () => {
      // Scoped to this suite's own queues, never flushdb().
      const keys = await redis.keys(`{${QUEUE_PREFIX}/*`);
      if (keys.length > 0) await redis.del(...keys);
    });

    afterAll(async () => {
      await redis.quit();
    });

    scenarios({ queueFactory: () => createEventingGroupQueueFactory({ dependencies: { redis } }) });
  });
});
