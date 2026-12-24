/**
 * @vitest-environment node
 * The organization-wide key role lane, run on the real group queue over Redis at
 * LANGWATCH_TEST_REDIS_URL: one correction at a time per organization, a burst folded.
 * @see modules/organization/specs/seat-peak.feature
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  ROLE_DELETED_EVENT_TYPE,
  roleDeletedPayloadSchema,
} from "@langwatch/authz-contract";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { SeatPeakCorrections } from "../seat-peak-correction.subscriber.ts";
import { buildSeatPeakPipeline, type SeatPeakDefinition } from "../seat-peak.pipeline.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const QUEUE_PREFIX = "test/seat-peak-lane";
const LANE = "organization_seat_peak.seatPeakRoleDeleted";
const AUTHZ_AGGREGATE_TYPE = "authz_grant";
/** Long enough that a correction staged while one runs is due before that one finishes. */
const CORRECTION_MS = 3_000;
const ACME = "org_acme";
const OTHER = "org_other";

/** authz's pipeline, as its contract names the key role deletion. */
function authzStandIn() {
  return definePipeline({
    name: "authz_stand_in",
    aggregate: defineAggregate({ type: AUTHZ_AGGREGATE_TYPE }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(ROLE_DELETED_EVENT_TYPE),
        data: roleDeletedPayloadSchema,
      }),
    ])
    .build();
}

/** `stored` counts the organization's deletions whose store had finished when the run started. */
type Run = { organizationId: string; startedAt: number; endedAt: number | null; stored: number };

/** The registered pipeline on a real queue, its corrections recorded per organization. */
function harness({ redis }: { redis: RedisConnection }) {
  const runs: Run[] = [];
  const running = new Map<string, number>();
  const mostRunning = new Map<string, number>();
  const sent = new Map<string, number[]>();
  const corrections = createApiFixture<SeatPeakCorrections>({
    correctOrganization: async ({ organizationId }) => {
      const run: Run = {
        organizationId,
        startedAt: nowEpochMs(),
        endedAt: null,
        stored: sent.get(organizationId)?.length ?? 0,
      };
      runs.push(run);
      const now = (running.get(organizationId) ?? 0) + 1;
      running.set(organizationId, now);
      mostRunning.set(organizationId, Math.max(now, mostRunning.get(organizationId) ?? 0));
      await sleep(CORRECTION_MS);
      running.set(organizationId, (running.get(organizationId) ?? 1) - 1);
      run.endedAt = nowEpochMs();
    },
  });
  const pipeline = buildSeatPeakPipeline({
    fold: async () => undefined,
    opener: { open: async () => undefined },
    sender: () => ({ send: async () => undefined }),
    retention: { deleteDispatchedBefore: async () => 0 },
    corrections,
  });
  const queueName = `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}`;
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
    queueFactory: createEventingGroupQueueFactory({ dependencies: { redis } }),
    queueName,
  });
  const authz = eventing.register(authzStandIn());
  eventing.register(pipeline);

  let sequence = 0;
  const deleteKeyRole = async (organizationId: string) => {
    sequence += 1;
    const roleId = `apikey-role-${sequence}`;
    const at = nowEpochMs();
    await authz.service.storeEvents(
      [
        {
          id: `evt-${organizationId}-${sequence}`,
          aggregateId: roleId,
          aggregateType: AUTHZ_AGGREGATE_TYPE,
          tenantId: createTenantId(organizationId),
          createdAt: at,
          occurredAt: at,
          type: ROLE_DELETED_EVENT_TYPE,
          version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
          data: { roleId, actor: { type: "system", id: null } },
        },
      ],
      { tenantId: createTenantId(organizationId) },
    );
    sent.set(organizationId, [...(sent.get(organizationId) ?? []), at]);
  };
  const runsOf = (organizationId: string) =>
    runs.filter((run) => run.organizationId === organizationId);
  /**
   * The last deletion stored before a run started, by order rather than by clock: a deletion sent
   * in the same millisecond a run starts comes after it. The run's start waits after this one.
   */
  const lastSentBefore = (run: Run) => (sent.get(run.organizationId) ?? [])[run.stored - 1] ?? 0;
  return { eventing, deleteKeyRole, runsOf, mostRunning, lastSentBefore, pipeline };
}

/** The start delay the lane registers with: the projection wait each correction honours. */
function declaredDelay(pipeline: SeatPeakDefinition): number | undefined {
  let delay: number | undefined;
  const registry = createApiFixture<
    Parameters<NonNullable<SeatPeakDefinition["globalProjections"]>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => {
      if (subscriber.name === LANE) delay = subscriber.options?.delay;
    },
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  return delay;
}

describe.skipIf(!redisUrl)("organization's key role deletions on the real queue", () => {
  let redis: RedisConnection;
  const closing: EventSourcing[] = [];

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterEach(async () => {
    await Promise.all(closing.splice(0).map((eventing) => eventing.close()));
    // Scoped to this suite's own queues, never flushdb().
    const keys = await redis.keys(`{${QUEUE_PREFIX}/*`);
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await redis.quit();
  });

  describe("given two organizations deleting many API key roles at once", () => {
    describe("when more deletions arrive while the first organization's correction runs", () => {
      /** @scenario "A burst of key role deletions corrects an organization's seats one read at a time" */
      it("runs one correction at a time per organization, folds each burst and waits after its last deletion", async () => {
        const { eventing, deleteKeyRole, runsOf, mostRunning, lastSentBefore, pipeline } = harness({
          redis,
        });
        closing.push(eventing);
        const projectionWait = declaredDelay(pipeline) ?? 0;
        expect(projectionWait).toBeGreaterThan(0);

        for (let index = 0; index < 10; index++) {
          await deleteKeyRole(ACME);
          if (index % 4 === 0) await deleteKeyRole(OTHER);
          await sleep(100);
        }
        await vi.waitFor(() => expect(runsOf(ACME).length).toBeGreaterThan(0), {
          timeout: 10_000,
          interval: 25,
        });
        for (let index = 0; index < 5; index++) {
          await deleteKeyRole(ACME);
          await sleep(50);
        }
        await vi.waitFor(
          () => {
            expect(runsOf(ACME).filter((run) => run.endedAt !== null).length).toBeGreaterThan(1);
            expect(runsOf(OTHER).filter((run) => run.endedAt !== null).length).toBeGreaterThan(0);
          },
          { timeout: 20_000, interval: 50 },
        );

        const [first, waiting] = runsOf(ACME);
        const [other] = runsOf(OTHER);
        expect(mostRunning.get(ACME)).toBe(1);
        expect(runsOf(ACME)).toHaveLength(2);
        expect(runsOf(OTHER)).toHaveLength(1);
        for (const run of [first, waiting, other]) {
          if (run === undefined) throw new Error("expected a correction run");
          expect(run.startedAt - lastSentBefore(run)).toBeGreaterThanOrEqual(projectionWait);
        }
        if (first === undefined || waiting === undefined) throw new Error("expected two runs");
        // The waiting correction was due before the running one ended, and waited for it.
        expect(lastSentBefore(waiting) + projectionWait).toBeLessThan(first.endedAt ?? 0);
        expect(waiting?.startedAt).toBeGreaterThanOrEqual(first?.endedAt ?? Infinity);
        expect(other?.startedAt).toBeLessThan(first?.endedAt ?? 0);
      });
    });
  });
});
