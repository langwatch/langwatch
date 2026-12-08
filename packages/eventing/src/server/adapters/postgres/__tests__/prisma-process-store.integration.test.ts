import { createHash } from "node:crypto";

import {
  PrismaConfigService,
  PrismaConnectionService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
  PrismaQueryGuard,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import { Temporal, toDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { JsonValue } from "../../../../process-manager/json.ts";
import type { ProcessRef } from "../../../../process-manager/processManager.types.ts";
import type {
  NewOutboxMessage,
  ProcessCommit,
} from "../../../../process-manager/stores/processStore.types.ts";
import {
  consumedInboxSweepDelete,
  dispatchedOutboxSweepDelete,
  PrismaProcessStore,
} from "../prisma-process-store.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) {
    throw new Error("DATABASE_URL is required for PrismaProcessStore persistence tests");
  }
  return connection.client;
}

/**
 * The store over one side of a race. The acknowledgements are plain writes, so the side's own
 * transaction carries them; the store's guard asks for `$transaction`, which a side never opens.
 */
function storeOn(tx: Prisma.TransactionClient): PrismaProcessStore {
  const database = new Proxy(tx, {
    get: (target, key) =>
      key === "$transaction"
        ? () => Promise.reject(new Error("a race side opens no nested transaction"))
        : Reflect.get(target, key),
  });
  return PrismaProcessStore.create({ database });
}

// Assigned in beforeAll, only for a suite that isn't skipped — see
// describe.skipIf(!databaseUrl) below.
let prisma: PrismaClient;
let store: PrismaProcessStore;
let processName: string;

function ref(processKey = "conversation-1", projectId = "project-1"): ProcessRef {
  return { processName, projectId, processKey };
}

function message(messageKey: string, overrides: Partial<NewOutboxMessage> = {}): NewOutboxMessage {
  return {
    messageKey,
    intentType: "langy.test.intent",
    payload: {
      conversationId: "conversation-1",
      nested: { flags: [true, null], count: 2 },
    },
    traceCarrier: {
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: "vendor=value",
      baggage: "tenant.id=tenant-1,user.id=user-1",
      "x-custom-propagation": "preserved",
    },
    userId: "user-1",
    ...overrides,
  };
}

function commit({
  target = ref(),
  sourceEventId = "event-1",
  expectedRevision = 0,
  state = { step: 1 },
  nextWakeAt = null,
  messages = [message("message-1")],
  now = 1_000,
  tenantId = "tenant-1",
}: {
  target?: ProcessRef;
  sourceEventId?: string | null;
  expectedRevision?: number;
  state?: JsonValue;
  nextWakeAt?: number | null;
  messages?: NewOutboxMessage[];
  now?: number;
  tenantId?: string;
} = {}): ProcessCommit<JsonValue> {
  return {
    ref: target,
    tenantId,
    userId: "user-1",
    sourceEventId,
    expectedRevision,
    state,
    nextWakeAt,
    messages,
    now,
  };
}

async function clean(): Promise<void> {
  const where = {
    processName: { in: [processName, `${processName}-other`] },
    projectId: { in: ["project-1", "project-2"] },
  };
  await cleanupTestRows(prisma, [
    ["processManagerOutbox", where],
    ["processManagerInbox", where],
    ["processManagerInstance", where],
  ]);
}

describe.skipIf(!databaseUrl)("PrismaProcessStore", () => {
  beforeAll(() => {
    prisma = database();
    store = PrismaProcessStore.create({ database: prisma });
  });

  beforeEach(() => {
    processName = `process-store-${nanoid(10)}`;
  });

  afterEach(async () => {
    await clean();
  });

  it("commits state, inbox, wake, and deduped outbox rows atomically", async () => {
    const targetA = ref("conversation-a");
    const targetB = ref("conversation-b");
    const sourceEventId = "shared-event";

    const results = await Promise.all([
      store.commit(
        commit({
          target: targetA,
          sourceEventId,
          state: { winner: "a" },
          messages: [message("shared-message")],
        }),
      ),
      store.commit(
        commit({
          target: targetB,
          sourceEventId,
          state: { winner: "b" },
          messages: [message("shared-message")],
        }),
      ),
    ]);

    expect(results.map((result) => result.outcome).toSorted()).toEqual([
      "committed",
      "duplicateEvent",
    ]);
    expect(
      await prisma.processManagerInstance.count({
        where: { processName, projectId: "project-1" },
      }),
    ).toBe(1);
    expect(
      await prisma.processManagerInbox.count({
        where: { processName, projectId: "project-1" },
      }),
    ).toBe(1);
    expect(
      await prisma.processManagerOutbox.count({
        where: { processName, projectId: "project-1" },
      }),
    ).toBe(1);
  });

  it("treats a duplicate inbox event as a complete no-op", async () => {
    await store.commit(commit());

    const duplicate = await store.commit(
      commit({
        expectedRevision: 1,
        state: { step: 2 },
        messages: [message("message-2")],
        now: 2_000,
      }),
    );

    expect(duplicate).toEqual({ outcome: "duplicateEvent" });
    expect(await store.findByRef({ ref: ref() })).toEqual(
      expect.objectContaining({ state: { step: 1 }, revision: 1 }),
    );
    expect((await store.findMessagesByRef({ ref: ref() })).map((row) => row.messageKey)).toEqual([
      "message-1",
    ]);
  });

  it("allows exactly one concurrent revision CAS and rolls back the loser", async () => {
    await store.commit(commit());

    const results = await Promise.all([
      store.commit(
        commit({
          sourceEventId: "event-a",
          expectedRevision: 1,
          state: { winner: "a" },
          messages: [message("message-a")],
          now: 2_000,
        }),
      ),
      store.commit(
        commit({
          sourceEventId: "event-b",
          expectedRevision: 1,
          state: { winner: "b" },
          messages: [message("message-b")],
          now: 2_000,
        }),
      ),
    ]);

    expect(results.map((result) => result.outcome).toSorted()).toEqual([
      "committed",
      "revisionConflict",
    ]);
    const conflictIndex = results.findIndex((result) => result.outcome === "revisionConflict");
    const losingEvent = conflictIndex === 0 ? "event-a" : "event-b";
    const losingMessage = conflictIndex === 0 ? "message-a" : "message-b";
    expect(
      await prisma.processManagerInbox.count({
        where: {
          processName,
          projectId: "project-1",
          sourceEventId: losingEvent,
        },
      }),
    ).toBe(0);
    expect(
      await prisma.processManagerOutbox.count({
        where: {
          processName,
          projectId: "project-1",
          messageKey: losingMessage,
        },
      }),
    ).toBe(0);
    expect((await store.findByRef({ ref: ref() }))?.revision).toBe(2);
  });

  it("deduplicates message keys without rejecting the state transition", async () => {
    await store.commit(commit());

    const result = await store.commit(
      commit({
        sourceEventId: "event-2",
        expectedRevision: 1,
        state: { step: 2 },
        messages: [message("message-1")],
        now: 2_000,
      }),
    );

    expect(result).toEqual({
      outcome: "committed",
      revision: 2,
      insertedMessageKeys: [],
      duplicateMessageKeys: ["message-1"],
    });
    expect(
      await prisma.processManagerInbox.count({
        where: { processName, projectId: "project-1" },
      }),
    ).toBe(2);
    expect(
      await prisma.processManagerOutbox.count({
        where: { processName, projectId: "project-1" },
      }),
    ).toBe(1);
  });

  it("preserves the full W3C carrier through commit and lease", async () => {
    await store.commit(
      commit({
        messages: [message("live")],
      }),
    );

    const leased = await store.leaseDueMessages({
      now: 1_000,
      limit: 10,
      leaseDurationMs: 30_000,
    });

    expect(leased).toHaveLength(1);
    expect(leased[0]).toEqual(
      expect.objectContaining({
        messageKey: "live",
        traceCarrier: message("live").traceCarrier,
      }),
    );
  });

  it("leases a due message to only one competing worker", async () => {
    await store.commit(commit());

    const leases = await Promise.all([
      store.leaseDueMessages({
        now: 1_000,
        limit: 1,
        leaseDurationMs: 30_000,
      }),
      store.leaseDueMessages({
        now: 1_000,
        limit: 1,
        leaseDurationMs: 30_000,
      }),
    ]);

    expect(leases.flat().map((row) => row.messageKey)).toEqual(["message-1"]);
  });

  describe("given many writers racing on one process", () => {
    /** @scenario Concurrent envelopes for one endpoint all land */
    it("transact lands every concurrent append with no conflict outcome", async () => {
      const target = ref("hot-stream");
      const writers = 8;

      const results = await Promise.all(
        Array.from({ length: writers }, (_, index) =>
          store.transact<{ appended: string[] }>({
            ref: target,
            tenantId: "tenant-1",
            sourceEventId: `event-${index}`,
            now: 1_000 + index,
            apply: (current) => ({
              state: {
                appended: [...(current?.state.appended ?? []), `envelope-${index}`],
              },
              nextWakeAt: null,
              messages: [message(`append-${index}`)],
            }),
          }),
        ),
      );

      // The lock serialised them, and because each read happened inside it,
      // every writer landed: no revisionConflict outcome exists to return.
      for (const result of results) expect(result.outcome).toBe("committed");
      const instance = await store.findByRef<{ appended: string[] }>({
        ref: target,
      });
      expect(instance?.revision).toBe(writers);
      expect(instance?.state.appended).toHaveLength(writers);
      expect(new Set(instance?.state.appended).size).toBe(writers);
      const { count } = await store.countPendingMessages({
        ref: target,
        intentType: "langy.test.intent",
      });
      expect(count).toBe(writers);
    });

    it("transact still absorbs a duplicate source event", async () => {
      const target = ref("dedup-stream");
      const first = await store.transact<{ n: number }>({
        ref: target,
        tenantId: "tenant-1",
        sourceEventId: "same-event",
        now: 1_000,
        apply: () => ({ state: { n: 1 }, nextWakeAt: null, messages: [] }),
      });
      const replay = await store.transact<{ n: number }>({
        ref: target,
        tenantId: "tenant-1",
        sourceEventId: "same-event",
        now: 2_000,
        apply: () => ({ state: { n: 2 }, nextWakeAt: null, messages: [] }),
      });

      expect(first.outcome).toBe("committed");
      expect(replay.outcome).toBe("duplicateEvent");
      const instance = await store.findByRef<{ n: number }>({ ref: target });
      expect(instance?.state.n).toBe(1);
    });
  });

  describe("given a leased outbox message", () => {
    const base = 1_700_000_000_000;
    // processName is regenerated per test, so the identity is built inside
    // each one rather than captured at collection time.
    const identityOf = () => ({
      processName,
      projectId: "project-1",
      messageKey: "message-1",
    });

    describe("when the lease lapses and another dispatcher re-leases it", () => {
      it("rejects the stale acknowledgement and keeps the live lease intact", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const first = (
          await store.leaseDueMessages({
            now: base,
            limit: 1,
            leaseDurationMs: 100,
          })
        )[0]!;
        const second = (
          await store.leaseDueMessages({
            now: base + 100,
            limit: 1,
            leaseDurationMs: 100,
          })
        )[0]!;
        expect(second.leaseToken).not.toBe(first.leaseToken);

        const staleDispatch = await store.markDispatched({
          identity,
          leaseToken: first.leaseToken,
          now: base + 101,
        });
        const staleFail = await store.markFailed({
          identity,
          leaseToken: first.leaseToken,
          now: base + 102,
          nextAttemptAt: base + 1_000,
          dead: true,
        });
        expect(staleDispatch).toEqual({ applied: false });
        expect(staleFail).toEqual({ applied: false });

        // Each lease charged one delivery start; the fenced acknowledgements
        // changed nothing.
        expect(await store.findMessagesByRef({ ref: ref() })).toEqual([
          expect.objectContaining({
            status: "pending",
            attempts: 2,
            leaseToken: second.leaseToken,
          }),
        ]);

        const liveDispatch = await store.markDispatched({
          identity,
          leaseToken: second.leaseToken,
          now: base + 103,
        });
        expect(liveDispatch).toEqual({ applied: true });
        expect(await store.findMessagesByRef({ ref: ref() })).toEqual([
          expect.objectContaining({
            status: "dispatched",
            attempts: 2,
            leaseToken: null,
          }),
        ]);
      });
    });

    describe("when the holder renews its lease while its delivery runs", () => {
      /** @scenario "Renewing a lease is fenced on the lease token" */
      it("keeps the message leased one more lease length from the renewal", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const held = (
          await store.leaseDueMessages({ now: base, limit: 1, leaseDurationMs: 100 })
        )[0]!;

        const renewal = await store.renewLease({
          identity,
          leaseToken: held.leaseToken,
          now: base + 90,
          leaseDurationMs: 100,
        });
        const beforeRenewedExpiry = await store.leaseDueMessages({
          now: base + 189,
          limit: 1,
          leaseDurationMs: 100,
        });

        expect(renewal).toEqual({ applied: true });
        expect(beforeRenewedExpiry).toEqual([]);
        expect(await store.findMessagesByRef({ ref: ref() })).toEqual([
          expect.objectContaining({ status: "pending", attempts: 1, leaseToken: held.leaseToken }),
        ]);
      });
    });

    describe("when a holder whose lease was taken over renews it", () => {
      /** @scenario "Renewing a lease is fenced on the lease token" */
      it("refuses the renewal and leaves the new holder's lease untouched", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const first = (
          await store.leaseDueMessages({ now: base, limit: 1, leaseDurationMs: 100 })
        )[0]!;
        const second = (
          await store.leaseDueMessages({ now: base + 100, limit: 1, leaseDurationMs: 100 })
        )[0]!;

        const staleRenewal = await store.renewLease({
          identity,
          leaseToken: first.leaseToken,
          now: base + 150,
          leaseDurationMs: 10_000,
        });
        const afterSecondLapses = await store.leaseDueMessages({
          now: base + 200,
          limit: 1,
          leaseDurationMs: 100,
        });

        expect(staleRenewal).toEqual({ applied: false });
        expect(afterSecondLapses).toEqual([
          expect.objectContaining({ attempts: 3, messageKey: identity.messageKey }),
        ]);
        expect(afterSecondLapses[0]!.leaseToken).not.toBe(second.leaseToken);
      });
    });

    describe("when two acknowledgements of one lease land at the same moment", () => {
      /** @scenario "Two acknowledgements of one lease: the second is refused" */
      it("applies the dispatch and refuses the failure, which waited on the row", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const leased = (
          await store.leaseDueMessages({ now: base, limit: 1, leaseDurationMs: 100 })
        )[0]!;

        const acknowledgements = await raceOnOneRow({
          prisma,
          table: "ProcessManagerOutbox",
          first: (tx) =>
            storeOn(tx).markDispatched({ identity, leaseToken: leased.leaseToken, now: base + 10 }),
          second: (tx) =>
            storeOn(tx).markFailed({
              identity,
              leaseToken: leased.leaseToken,
              now: base + 11,
              nextAttemptAt: base + 1_000,
              dead: true,
            }),
        });

        expect(acknowledgements.first).toEqual({ applied: true });
        expect(acknowledgements.second).toEqual({ applied: false });
        expect(await store.findMessagesByRef({ ref: ref() })).toEqual([
          expect.objectContaining({ status: "dispatched", leaseToken: null }),
        ]);
      });
    });

    describe("when a lease is released while another worker takes the message over", () => {
      /** @scenario "A release that lost its lease changes nothing" */
      it("refuses the release, which waited on the new lease", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const leased = (
          await store.leaseDueMessages({ now: base, limit: 1, leaseDurationMs: 100 })
        )[0]!;

        const { second } = await raceOnOneRow<unknown>({
          prisma,
          table: "ProcessManagerOutbox",
          first: (tx) =>
            storeOn(tx).leaseDueMessages({ now: base + 101, limit: 1, leaseDurationMs: 100 }),
          second: (tx) =>
            storeOn(tx).releaseLease({
              identity,
              leaseToken: leased.leaseToken,
              now: base + 102,
            }),
        });

        expect(second).toEqual({ applied: false });
        const [row] = await store.findMessagesByRef({ ref: ref() });
        expect(row).toMatchObject({ attempts: 2 });
        expect(row?.leaseToken).not.toBeNull();
      });
    });

    describe("when the lease is released un-attempted", () => {
      it("hands the attempt back and leaves the message immediately due", async () => {
        const identity = identityOf();
        await store.commit(commit({ now: base }));
        const leased = (
          await store.leaseDueMessages({
            now: base,
            limit: 1,
            leaseDurationMs: 30_000,
          })
        )[0]!;
        expect(leased.attempts).toBe(1);

        const released = await store.releaseLease({
          identity,
          leaseToken: leased.leaseToken,
          now: base + 10,
        });
        expect(released).toEqual({ applied: true });

        // The attempt the lease charged was handed back, and the message is
        // leasable in the same instant: no backoff for work that never ran.
        const again = (
          await store.leaseDueMessages({
            now: base + 10,
            limit: 1,
            leaseDurationMs: 30_000,
          })
        )[0]!;
        expect(again.messageKey).toBe("message-1");
        expect(again.attempts).toBe(1);

        // A release with the superseded token is a no-op.
        const stale = await store.releaseLease({
          identity,
          leaseToken: leased.leaseToken,
          now: base + 20,
        });
        expect(stale).toEqual({ applied: false });
      });
    });
  });

  it("persists retry, dead, and dispatched transitions with exact epoch times", async () => {
    const base = 1_700_000_000_000;
    await store.commit(
      commit({
        messages: [message("retry"), message("success")],
        now: base,
      }),
    );
    const initialLeases = await store.leaseDueMessages({
      now: base,
      limit: 10,
      leaseDurationMs: 30_000,
    });
    const retryLease = initialLeases.find((row) => row.messageKey === "retry")!;
    const successLease = initialLeases.find((row) => row.messageKey === "success")!;

    await store.markFailed({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "retry",
      },
      leaseToken: retryLease.leaseToken,
      now: base + 100,
      nextAttemptAt: base + 1_000,
      dead: false,
    });
    await store.markDispatched({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "success",
      },
      leaseToken: successLease.leaseToken,
      now: base + 200,
    });

    expect(
      await store.leaseDueMessages({
        now: base + 999,
        limit: 10,
        leaseDurationMs: 30_000,
      }),
    ).toEqual([]);
    const retryAgain = await store.leaseDueMessages({
      now: base + 1_000,
      limit: 10,
      leaseDurationMs: 30_000,
    });
    expect(retryAgain.map((row) => row.messageKey)).toEqual(["retry"]);

    await store.markFailed({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "retry",
      },
      leaseToken: retryAgain[0]!.leaseToken,
      now: base + 1_100,
      nextAttemptAt: base + 9_999,
      dead: true,
    });

    const rows = await prisma.processManagerOutbox.findMany({
      where: { processName, projectId: "project-1" },
      orderBy: { messageKey: "asc" },
    });
    expect(
      rows.map((row) => ({
        key: row.messageKey,
        status: row.status,
        attempts: row.attempts,
        nextAttemptAt: row.nextAttemptAt.getTime(),
        dispatchedAt: row.dispatchedAt?.getTime() ?? null,
        leaseToken: row.leaseToken,
        updatedAt: row.updatedAt.getTime(),
      })),
    ).toEqual([
      {
        key: "retry",
        status: "dead",
        attempts: 2,
        nextAttemptAt: base + 9_999,
        dispatchedAt: null,
        leaseToken: null,
        updatedAt: base + 1_100,
      },
      {
        key: "success",
        status: "dispatched",
        attempts: 1,
        nextAttemptAt: base,
        dispatchedAt: base + 200,
        leaseToken: null,
        updatedAt: base + 200,
      },
    ]);
  });

  it("returns only due wakes with the revision that scheduled them", async () => {
    await store.commit(commit({ target: ref("due"), nextWakeAt: 1_500, messages: [] }));
    await store.commit(
      commit({
        target: ref("future"),
        sourceEventId: "event-2",
        nextWakeAt: 2_500,
        messages: [],
      }),
    );
    await store.commit(
      commit({
        target: ref("none"),
        sourceEventId: "event-3",
        nextWakeAt: null,
        messages: [],
      }),
    );

    expect(await store.findDueWakes({ now: 2_000, limit: 10 })).toEqual([
      { ref: ref("due"), revision: 1, wakeAt: 1_500 },
    ]);
  });

  it("filters raw-SQL outbox leases and wake scans by process name", async () => {
    const selected = ref("selected");
    const other = {
      ...ref("other"),
      processName: `${processName}-other`,
    };
    await store.commit(
      commit({
        target: selected,
        nextWakeAt: 1_500,
        messages: [message("selected-message")],
      }),
    );
    await store.commit(
      commit({
        target: other,
        sourceEventId: "event-other",
        nextWakeAt: 1_500,
        messages: [message("other-message")],
      }),
    );

    const leased = await store.leaseDueMessages({
      now: 2_000,
      limit: 10,
      leaseDurationMs: 30_000,
      processNames: [processName],
    });
    expect(leased.map((row) => row.messageKey)).toEqual(["selected-message"]);

    const wakes = await store.findDueWakes({
      now: 2_000,
      limit: 10,
      processNames: [processName],
    });
    expect(wakes).toEqual([{ ref: selected, revision: 1, wakeAt: 1_500 }]);
  });

  describe("given due wakes for workers to claim", () => {
    const claimedAt = 2_000;
    const leaseMs = 60_000;

    async function armWakes(keys: string[]): Promise<void> {
      for (const [index, key] of keys.entries()) {
        await store.commit(
          commit({
            target: ref(key),
            sourceEventId: `event-${key}`,
            nextWakeAt: 1_500 + index,
            messages: [],
          }),
        );
      }
    }

    function claim({
      on = store,
      now = claimedAt,
      limit = 10,
    }: { on?: PrismaProcessStore; now?: number; limit?: number } = {}) {
      return on.leaseDueWakes({
        now,
        limit,
        leaseDurationMs: leaseMs,
        processNames: [processName],
      });
    }

    function commitNextWake({ revision, nextWakeAt }: { revision: number; nextWakeAt: number }) {
      return store.commit(
        commit({
          target: ref("sweep"),
          sourceEventId: null,
          expectedRevision: revision,
          nextWakeAt,
          messages: [],
          now: claimedAt,
        }),
      );
    }

    function release(over: Pick<PrismaProcessStore, "releaseWakeClaim"> = store) {
      return over.releaseWakeClaim({
        ref: ref("sweep"),
        revision: 1,
        wakeAt: 1_500,
        claimedUntil: claimedAt + leaseMs,
      });
    }

    describe("when a caller finds due wakes", () => {
      /** @scenario "Finding due wakes claims nothing" */
      it("lists the wake every time and leaves it for a claim", async () => {
        await armWakes(["sweep"]);
        const find = () =>
          store.findDueWakes({ now: claimedAt, limit: 10, processNames: [processName] });

        expect(await find()).toEqual([{ ref: ref("sweep"), revision: 1, wakeAt: 1_500 }]);
        expect(await find()).toEqual([{ ref: ref("sweep"), revision: 1, wakeAt: 1_500 }]);
        expect((await store.findByRef({ ref: ref("sweep") }))?.nextWakeAt).toBe(1_500);
        expect(await claim()).toHaveLength(1);
      });
    });

    describe("when a second worker claims while the first still holds its rows", () => {
      /** @scenario "Concurrent claims take disjoint batches" */
      it("skips the held rows without waiting and takes the rest", async () => {
        const keys = ["sweep-0", "sweep-1", "sweep-2", "sweep-3"];
        await armWakes(keys);

        const { first, second } = await prisma.$transaction(async (tx) => {
          const held = await claim({ on: storeOn(tx), limit: 2 });
          return { first: held, second: await claim() };
        });

        const handed = [...first, ...second].map((wake) => wake.ref.processKey);
        expect(first.map((wake) => wake.ref.processKey)).toEqual(["sweep-0", "sweep-1"]);
        expect(second.map((wake) => wake.ref.processKey)).toEqual(["sweep-2", "sweep-3"]);
        expect(handed.toSorted()).toEqual(keys);
        expect(await claim()).toEqual([]);
      });
    });

    describe("when a worker claims a wake due in the past", () => {
      /** @scenario "A claimed wake carries the time it was due" */
      it("reports the due instant and the scheduling revision, not the lease end", async () => {
        await armWakes(["sweep"]);

        expect(await claim()).toEqual([{ ref: ref("sweep"), revision: 1, wakeAt: 1_500 }]);
        expect(await store.findByRef({ ref: ref("sweep") })).toMatchObject({
          revision: 1,
          nextWakeAt: claimedAt + leaseMs,
          updatedAt: 1_000,
        });
      });
    });

    describe("when a claimed wake is never handled", () => {
      /** @scenario "A claimed wake nobody commits or releases fires again after its lease" */
      it("hands it out again at the same revision only once the lease has ended", async () => {
        await armWakes(["sweep"]);
        await claim();

        expect(await claim({ now: claimedAt + leaseMs - 1 })).toEqual([]);
        expect(await claim({ now: claimedAt + leaseMs })).toEqual([
          { ref: ref("sweep"), revision: 1, wakeAt: claimedAt + leaseMs },
        ]);
      });
    });

    describe("when the claimed wake's handler commits a next wake time", () => {
      /** @scenario "A handled wake is next due when its handler said" */
      it("is next due at the handler's time, not at the end of the lease", async () => {
        await armWakes(["sweep"]);
        const [wake] = await claim();
        const handlerNextWakeAt = claimedAt + 5_000;

        await expect(
          commitNextWake({ revision: wake?.revision ?? -1, nextWakeAt: handlerNextWakeAt }),
        ).resolves.toMatchObject({ outcome: "committed", revision: 2 });

        expect((await store.findByRef({ ref: ref("sweep") }))?.nextWakeAt).toBe(handlerNextWakeAt);
        expect(await claim({ now: handlerNextWakeAt })).toEqual([
          { ref: ref("sweep"), revision: 2, wakeAt: handlerNextWakeAt },
        ]);
      });
    });

    describe("when the worker releases the claim unhandled", () => {
      /** @scenario "A released claim is due again at the time it was first due" */
      it("restores the due instant, so the next claim takes it with that instant", async () => {
        await armWakes(["sweep"]);
        await claim();

        expect(await release()).toEqual({ applied: true });
        expect((await store.findByRef({ ref: ref("sweep") }))?.nextWakeAt).toBe(1_500);
        expect(await claim({ now: claimedAt + 1 })).toEqual([
          { ref: ref("sweep"), revision: 1, wakeAt: 1_500 },
        ]);
      });
    });

    describe("when the claim is released after a commit re-armed the wake", () => {
      /** @scenario "Releasing a claim after a commit re-armed the wake changes nothing" */
      it("reports the release as not applied and keeps the commit's wake", async () => {
        await armWakes(["sweep"]);
        await claim();
        await commitNextWake({ revision: 1, nextWakeAt: claimedAt + 5_000 });

        expect(await release()).toEqual({ applied: false });
        expect((await store.findByRef({ ref: ref("sweep") }))?.nextWakeAt).toBe(claimedAt + 5_000);
      });

      /** @scenario "Releasing a claim after a commit re-armed the wake changes nothing" */
      it("keeps a wake armed while the release waited on it", async () => {
        await armWakes(["sweep"]);
        await claim();

        const { second } = await raceOnOneRow<unknown>({
          prisma,
          table: "ProcessManagerInstance",
          first: (tx) =>
            tx.processManagerInstance.updateMany({
              where: ref("sweep"),
              data: { revision: 2, nextWakeAt: new Date(claimedAt + 5_000) },
            }),
          second: (tx) => release(storeOn(tx)),
        });

        expect(second).toEqual({ applied: false });
        expect((await store.findByRef({ ref: ref("sweep") }))?.nextWakeAt).toBe(claimedAt + 5_000);
      });
    });
  });

  it("lists one process's instance keys across the named projects only", async () => {
    await store.commit(commit({ target: ref("in-one", "project-1"), messages: [] }));
    await store.commit(commit({ target: ref("in-two", "project-2"), messages: [] }));
    await store.commit(
      commit({
        target: { ...ref("other-name"), processName: `${processName}-other` },
        messages: [],
      }),
    );

    const keys = await store.findProcessKeys({
      processName,
      projectIds: ["project-1", "project-2"],
    });
    expect(keys.toSorted()).toEqual(["in-one", "in-two"]);
    expect(await store.findProcessKeys({ processName, projectIds: ["project-2"] })).toEqual([
      "in-two",
    ]);
    expect(await store.findProcessKeys({ processName, projectIds: [] })).toEqual([]);
  });

  it("isolates identical process and message keys by project", async () => {
    const projectOne = ref("same-conversation", "project-1");
    const projectTwo = ref("same-conversation", "project-2");
    await store.commit(
      commit({
        target: projectOne,
        state: { project: 1 },
        tenantId: "tenant-1",
      }),
    );
    await store.commit(
      commit({
        target: projectTwo,
        state: { project: 2 },
        tenantId: "tenant-2",
      }),
    );

    expect(await store.findByRef({ ref: projectOne })).toEqual(
      expect.objectContaining({ tenantId: "tenant-1", state: { project: 1 } }),
    );
    expect(await store.findByRef({ ref: projectTwo })).toEqual(
      expect.objectContaining({ tenantId: "tenant-2", state: { project: 2 } }),
    );
    expect(await store.findMessagesByRef({ ref: projectOne })).toHaveLength(1);
    expect(await store.findMessagesByRef({ ref: projectTwo })).toHaveLength(1);
  });

  it("prunes only dispatched rows past the cutoff, across projects and statuses", async () => {
    const base = 1_700_000_000_000;
    const cutoff = base + 10_000;

    const oldDispatchedProjectOne = ref("old-dispatched-1", "project-1");
    const oldDispatchedProjectTwo = ref("old-dispatched-2", "project-2");
    const freshDispatched = ref("fresh-dispatched", "project-1");
    const stillPending = ref("still-pending", "project-1");
    const deadLetter = ref("dead-letter", "project-1");

    await store.commit(
      commit({
        target: oldDispatchedProjectOne,
        sourceEventId: "event-old-1",
        messages: [message("old-dispatched-1-msg")],
        now: base,
      }),
    );
    await store.commit(
      commit({
        target: oldDispatchedProjectTwo,
        sourceEventId: "event-old-2",
        tenantId: "tenant-2",
        messages: [message("old-dispatched-2-msg")],
        now: base,
      }),
    );
    await store.commit(
      commit({
        target: freshDispatched,
        sourceEventId: "event-fresh",
        messages: [message("fresh-dispatched-msg")],
        now: base,
      }),
    );
    await store.commit(
      commit({
        target: deadLetter,
        sourceEventId: "event-dead",
        messages: [message("dead-letter-msg")],
        now: base,
      }),
    );
    // Committed with a nextAttemptAt past the lease scan's `now` below, so it
    // is never leased and stays genuinely pending (not just un-dispatched).
    await store.commit(
      commit({
        target: stillPending,
        sourceEventId: "event-pending",
        messages: [message("still-pending-msg")],
        now: cutoff + 5_000,
      }),
    );

    const leased = await store.leaseDueMessages({
      now: base,
      limit: 10,
      leaseDurationMs: 30_000,
    });
    const leaseFor = (messageKey: string) => leased.find((row) => row.messageKey === messageKey)!;

    await store.markDispatched({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "old-dispatched-1-msg",
      },
      leaseToken: leaseFor("old-dispatched-1-msg").leaseToken,
      now: base + 1_000,
    });
    await store.markDispatched({
      identity: {
        processName,
        projectId: "project-2",
        messageKey: "old-dispatched-2-msg",
      },
      leaseToken: leaseFor("old-dispatched-2-msg").leaseToken,
      now: base + 1_000,
    });
    await store.markDispatched({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "fresh-dispatched-msg",
      },
      leaseToken: leaseFor("fresh-dispatched-msg").leaseToken,
      now: cutoff + 1_000,
    });
    await store.markFailed({
      identity: {
        processName,
        projectId: "project-1",
        messageKey: "dead-letter-msg",
      },
      leaseToken: leaseFor("dead-letter-msg").leaseToken,
      now: base + 1_000,
      nextAttemptAt: base + 2_000,
      dead: true,
    });

    const deletedCount = await store.deleteDispatchedBefore({
      processName,
      before: cutoff,
    });

    // The call must not throw (this doubles as the regression test for the
    // cross-tenant multitenancy-guard bug) and must delete exactly the two
    // dispatched rows older than the cutoff, regardless of project.
    expect(deletedCount).toBe(2);

    const remaining = await prisma.processManagerOutbox.findMany({
      where: {
        processName,
        projectId: { in: ["project-1", "project-2"] },
      },
      orderBy: { messageKey: "asc" },
    });
    expect(remaining.map((row) => ({ key: row.messageKey, status: row.status }))).toEqual([
      { key: "dead-letter-msg", status: "dead" },
      { key: "fresh-dispatched-msg", status: "dispatched" },
      { key: "still-pending-msg", status: "pending" },
    ]);
  });

  // A source event id is `idempotencyKey ?? id`, composed by whichever pipeline
  // emits the command. These run against real Postgres because the failure they
  // pin is the database refusing the index row (SQLSTATE 54000) — an in-memory
  // store cannot express it, and a string-length assertion would not observe it.
  describe("given a source event id far past the btree index limit", () => {
    // The filler has to be INCOMPRESSIBLE or this whole block is a test that cannot fail.
    // Postgres pglz-compresses a datum before it goes into the index, so repetitive filler
    // shrinks under the limit and inserts happily against the OLD index too. The production
    // value was a base64 thought signature — high entropy, no compression — so the fixture
    // chains sha256 digests: deterministic across runs, and pglz cannot shrink it either.
    const incompressible = (length: number): string => {
      let out = "";
      let block = createHash("sha256").update("langy-tool-call").digest("hex");
      while (out.length < length) {
        out += block;
        block = createHash("sha256").update(block).digest("hex");
      }
      return out.slice(0, length);
    };
    // 3,017 characters is what production actually sent: a Gemini thought
    // signature stapled onto a tool call id, inside a composed idempotency key.
    const oversized = (suffix = "") =>
      `project-1:langyconv_1:tool-start:oljdh6z0_ts_${incompressible(2936)}${suffix}`;

    it("is still rejected by the pre-fix index shape", async () => {
      // Builds a replica of the constraint as it was before the digest key and
      // shows Postgres itself refusing this exact value. This is the assertion
      // that gives the rest of the block its meaning: without it, a fixture
      // that drifted into being compressible would make them all vacuous.
      await prisma.$executeRawUnsafe(
        `CREATE TEMP TABLE pre_fix_inbox ("processName" TEXT, "projectId" TEXT, "sourceEventId" TEXT)`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX pre_fix_inbox_key ON pre_fix_inbox("processName", "projectId", "sourceEventId")`,
      );

      await expect(
        prisma.$executeRawUnsafe(
          `${
            skipTenantCheck({
              // A probe against a session-local temp table, which holds no tenant's rows.
              SKIP_TENANT_CHECK: true,
            }).sql
          }\nINSERT INTO pre_fix_inbox VALUES ($1, $2, $3)`,
          processName,
          "project-1",
          oversized(),
        ),
      ).rejects.toThrow(/exceeds btree version \d+ maximum/);
    });

    describe("when the process commits its consumption of the event", () => {
      /** @scenario A source event id far past the index limit is still consumed */
      it("commits instead of failing on the index row size", async () => {
        const result = await store.commit(commit({ sourceEventId: oversized(), messages: [] }));

        expect(result.outcome).toBe("committed");
      });

      /** @scenario A source event id far past the index limit is still consumed */
      it("keeps the raw source event id on the row for diagnostics", async () => {
        const sourceEventId = oversized();
        await store.commit(commit({ sourceEventId, messages: [] }));

        const row = await prisma.processManagerInbox.findFirst({
          where: { processName, projectId: "project-1" },
        });
        expect(row?.sourceEventId).toBe(sourceEventId);
      });
    });

    describe("when two such ids share a long common prefix", () => {
      /** @scenario Two different long source event ids stay distinct */
      it("consumes both without mistaking one for the other", async () => {
        const first = await store.commit(
          commit({
            target: ref("conversation-a"),
            sourceEventId: oversized("-a"),
            messages: [],
          }),
        );
        const second = await store.commit(
          commit({
            target: ref("conversation-b"),
            sourceEventId: oversized("-b"),
            messages: [],
          }),
        );

        expect([first.outcome, second.outcome]).toEqual(["committed", "committed"]);
        expect(
          await prisma.processManagerInbox.count({
            where: { processName, projectId: "project-1" },
          }),
        ).toBe(2);
      });
    });

    describe("when the same event is delivered again", () => {
      /** @scenario Redelivery of a long source event id is still deduplicated */
      it("reports the redelivery as a duplicate and writes no second row", async () => {
        const sourceEventId = oversized();
        await store.commit(commit({ sourceEventId, messages: [] }));

        const redelivery = await store.commit(
          commit({ sourceEventId, expectedRevision: 1, messages: [] }),
        );

        expect(redelivery.outcome).toBe("duplicateEvent");
        expect(
          await prisma.processManagerInbox.count({
            where: { processName, projectId: "project-1" },
          }),
        ).toBe(1);
      });
    });

    describe("when a later event arrives for the same process", () => {
      /** @scenario A long source event id no longer blocks the process */
      it("processes the later event instead of wedging on the oversized one", async () => {
        const first = await store.commit(commit({ sourceEventId: oversized(), messages: [] }));
        expect(first.outcome).toBe("committed");

        const later = await store.commit(
          commit({
            sourceEventId: "event-after-the-oversized-one",
            expectedRevision: 1,
            state: { step: 2 },
            messages: [message("later-message")],
          }),
        );

        expect(later).toMatchObject({ outcome: "committed", revision: 2 });
      });
    });
  });

  describe("given dead outbox messages", () => {
    async function commitAndKill(messageKey: string): Promise<void> {
      await store.commit(
        commit({
          sourceEventId: `event-${messageKey}`,
          expectedRevision: 0,
          messages: [message(messageKey)],
        }),
      );
      const [leased] = await store.leaseDueMessages({
        now: 2_000,
        limit: 10,
        leaseDurationMs: 30_000,
        processNames: [processName],
      });
      await store.markFailed({
        identity: {
          processName,
          projectId: "project-1",
          messageKey,
        },
        leaseToken: leased!.leaseToken,
        now: 2_000,
        nextAttemptAt: 3_000,
        dead: true,
      });
    }

    /** @scenario Dead lettered batches can be requeued */
    it("requeues them as pending with a fresh attempt budget, due now", async () => {
      await commitAndKill("send:endpoint-a:deadbeef");

      const requeued = await store.requeueDeadMessages({
        processName,
        projectId: "project-1",
        processKey: "conversation-1",
        now: 5_000,
      });
      expect(requeued).toBe(1);

      const leased = await store.leaseDueMessages({
        now: 5_001,
        limit: 10,
        leaseDurationMs: 30_000,
        processNames: [processName],
      });
      expect(leased).toHaveLength(1);
      // The requeue reset the budget to zero; the fresh lease then charged
      // the first delivery start.
      expect(leased[0]).toMatchObject({
        messageKey: "send:endpoint-a:deadbeef",
        status: "pending",
        attempts: 1,
      });
    });

    it("a message key prefix narrows the requeue to one target's messages", async () => {
      await commitAndKill("send:endpoint-a:111111");
      const second = await store.commit(
        commit({
          sourceEventId: "event-second",
          expectedRevision: 1,
          state: { step: 2 },
          messages: [message("send:endpoint-b:222222")],
        }),
      );
      expect(second.outcome).toBe("committed");
      const [leasedB] = await store.leaseDueMessages({
        now: 2_500,
        limit: 10,
        leaseDurationMs: 30_000,
        processNames: [processName],
      });
      await store.markFailed({
        identity: {
          processName,
          projectId: "project-1",
          messageKey: "send:endpoint-b:222222",
        },
        leaseToken: leasedB!.leaseToken,
        now: 2_500,
        nextAttemptAt: 3_000,
        dead: true,
      });

      const requeued = await store.requeueDeadMessages({
        processName,
        projectId: "project-1",
        processKey: "conversation-1",
        messageKeyPrefix: "send:endpoint-b:",
        now: 6_000,
      });
      expect(requeued).toBe(1);

      const leased = await store.leaseDueMessages({
        now: 6_001,
        limit: 10,
        leaseDurationMs: 30_000,
        processNames: [processName],
      });
      expect(leased.map((m) => m.messageKey)).toEqual(["send:endpoint-b:222222"]);
    });
  });

  // The retention sweep is the one caller that deliberately has no processName predicate: it
  // reaps by age across every process manager, which is what makes it cover the six processes
  // that never registered a prune of their own.
  describe("given retention-eligible rows across every process name", () => {
    describe("when the retention sweep runs", () => {
      const ancient = 1_000;
      const recent = 900_000;
      const cutoff = 500_000;

      /** Commits one message and drives it to `dispatched` at `dispatchedAt`. */
      async function dispatchedRow({
        processKey,
        messageKey,
        sourceEventId,
        dispatchedAt,
        overrideProcessName,
      }: {
        processKey: string;
        messageKey: string;
        sourceEventId: string;
        dispatchedAt: number;
        overrideProcessName?: string;
      }): Promise<void> {
        const name = overrideProcessName ?? processName;
        const target: ProcessRef = {
          processName: name,
          projectId: "project-1",
          processKey,
        };
        await store.commit(
          commit({
            target,
            sourceEventId,
            messages: [message(messageKey)],
            now: ancient,
          }),
        );
        const leased = await store.leaseDueMessages({
          now: ancient,
          limit: 10,
          leaseDurationMs: 30_000,
          processNames: [name],
        });
        const lease = leased.find((row) => row.messageKey === messageKey)!;
        await store.markDispatched({
          identity: { processName: name, projectId: "project-1", messageKey },
          leaseToken: lease.leaseToken,
          now: dispatchedAt,
        });
      }

      /** @scenario "Dispatched outbox rows past the retention window are deleted" */
      it("deletes dispatched rows past the cutoff and keeps the ones inside it", async () => {
        await dispatchedRow({
          processKey: "expired",
          messageKey: "expired-msg",
          sourceEventId: "event-expired",
          dispatchedAt: ancient,
        });
        await dispatchedRow({
          processKey: "inside-window",
          messageKey: "inside-window-msg",
          sourceEventId: "event-inside",
          dispatchedAt: recent,
        });

        const deleted = await store.deleteDispatchedOutboxBatch({
          before: cutoff,
          limit: 5_000,
        });

        expect(deleted).toBe(1);
        const remaining = await prisma.processManagerOutbox.findMany({
          where: { processName, projectId: "project-1" },
          select: { messageKey: true },
        });
        expect(remaining.map((row) => row.messageKey)).toEqual(["inside-window-msg"]);
      });

      /** @scenario "Pending outbox rows are never swept" */
      it("keeps a pending row that is older than every retention window", async () => {
        await store.commit(
          commit({
            target: ref("still-pending", "project-1"),
            sourceEventId: "event-pending",
            messages: [message("pending-msg")],
            now: ancient,
          }),
        );

        expect(
          await store.deleteDispatchedOutboxBatch({
            before: cutoff,
            limit: 5_000,
          }),
        ).toBe(0);
        expect(await store.deleteDeadOutboxBatch({ before: cutoff, limit: 5_000 })).toBe(0);

        const leased = await store.leaseDueMessages({
          now: recent,
          limit: 10,
          leaseDurationMs: 30_000,
          processNames: [processName],
        });
        expect(leased.map((row) => row.messageKey)).toEqual(["pending-msg"]);
      });

      /** @scenario "Dead messages are retained until delivered or discarded" */
      it("keeps a dead row past every cutoff and reaps it only once discarded", async () => {
        const deadAt = 200_000;
        await store.commit(
          commit({
            target: ref("dead-letter", "project-1"),
            sourceEventId: "event-dead",
            messages: [message("dead-msg")],
            now: ancient,
          }),
        );
        const leased = await store.leaseDueMessages({
          now: ancient,
          limit: 10,
          leaseDurationMs: 30_000,
          processNames: [processName],
        });
        await store.markFailed({
          identity: {
            processName,
            projectId: "project-1",
            messageKey: "dead-msg",
          },
          leaseToken: leased[0]!.leaseToken,
          now: deadAt,
          nextAttemptAt: deadAt,
          dead: true,
        });

        // Undelivered work is retained: no cutoff reaps a DEAD row, however
        // far it predates one. Only the operator's discard starts its clock.
        expect(
          await store.deleteDispatchedOutboxBatch({
            before: cutoff,
            limit: 5_000,
          }),
        ).toBe(0);
        expect(await store.deleteDeadOutboxBatch({ before: recent, limit: 5_000 })).toBe(0);
        expect(
          await prisma.processManagerOutbox.count({
            where: { processName, projectId: "project-1" },
          }),
        ).toBe(1);

        await prisma.processManagerOutbox.updateMany({
          where: { processName, projectId: "project-1" },
          data: {
            status: "discarded",
            updatedAt: toDate(Temporal.Instant.fromEpochMilliseconds(deadAt)),
          },
        });
        expect(await store.deleteDeadOutboxBatch({ before: recent, limit: 5_000 })).toBe(1);
        expect(
          await prisma.processManagerOutbox.count({
            where: { processName, projectId: "project-1" },
          }),
        ).toBe(0);
      });

      /** @scenario "Consumed inbox rows past the retention window are deleted" */
      it("deletes inbox rows consumed before the cutoff and keeps later ones", async () => {
        await store.commit(
          commit({
            target: ref("old-inbox", "project-1"),
            sourceEventId: "event-old-inbox",
            messages: [],
            now: ancient,
          }),
        );
        await store.commit(
          commit({
            target: ref("recent-inbox", "project-1"),
            sourceEventId: "event-recent-inbox",
            messages: [],
            now: recent,
          }),
        );

        const deleted = await store.deleteConsumedInboxBatch({
          before: cutoff,
          limit: 5_000,
        });

        expect(deleted).toBe(1);
        const remaining = await prisma.processManagerInbox.findMany({
          where: { processName, projectId: "project-1" },
          select: { sourceEventId: true },
        });
        expect(remaining.map((row) => row.sourceEventId)).toEqual(["event-recent-inbox"]);
      });

      /** @scenario "The sweep reaches process names that never registered retention" */
      it("deletes rows of every process name in one pass", async () => {
        await dispatchedRow({
          processKey: "first",
          messageKey: "first-msg",
          sourceEventId: "event-first",
          dispatchedAt: ancient,
        });
        await dispatchedRow({
          processKey: "second",
          messageKey: "second-msg",
          sourceEventId: "event-second",
          dispatchedAt: ancient,
          overrideProcessName: `${processName}-other`,
        });

        const deleted = await store.deleteDispatchedOutboxBatch({
          before: cutoff,
          limit: 5_000,
        });

        expect(deleted).toBe(2);
        expect(
          await prisma.processManagerOutbox.count({
            where: {
              processName: { in: [processName, `${processName}-other`] },
              projectId: "project-1",
            },
          }),
        ).toBe(0);
      });

      /** @scenario "Process instances are left alone" */
      it("leaves the process instance row and its revision untouched", async () => {
        await dispatchedRow({
          processKey: "with-instance",
          messageKey: "with-instance-msg",
          sourceEventId: "event-with-instance",
          dispatchedAt: ancient,
        });
        const before = await store.findByRef({ ref: ref("with-instance") });

        await store.deleteDispatchedOutboxBatch({
          before: cutoff,
          limit: 5_000,
        });
        await store.deleteConsumedInboxBatch({ before: cutoff, limit: 5_000 });

        const after = await store.findByRef({ ref: ref("with-instance") });
        expect(after).not.toBeNull();
        expect(after!.revision).toBe(before!.revision);
      });

      it("never deletes more than the batch limit in one call", async () => {
        for (const index of [1, 2, 3]) {
          await dispatchedRow({
            processKey: `batched-${index}`,
            messageKey: `batched-${index}-msg`,
            sourceEventId: `event-batched-${index}`,
            dispatchedAt: ancient,
          });
        }

        expect(await store.deleteDispatchedOutboxBatch({ before: cutoff, limit: 2 })).toBe(2);
        expect(await store.deleteDispatchedOutboxBatch({ before: cutoff, limit: 2 })).toBe(1);
        expect(await store.deleteDispatchedOutboxBatch({ before: cutoff, limit: 2 })).toBe(0);
      });
    });

    // The production shape: the table holds thousands of rows still inside the retention window
    // and the sweep's cutoff matches none of them. On an empty table the planner's costs tie and
    // its pick says nothing, so each plan is taken over such rows, with fresh statistics, inside a
    // transaction that rolls back.
    describe("when the planner plans each sweep delete", () => {
      const liveRows = 5_000;
      const before = Date.UTC(2000, 0, 1);

      async function planOf({
        seed,
        table,
        statement,
      }: {
        seed: string;
        table: string;
        statement: Prisma.Sql;
      }): Promise<string> {
        let plan = "";
        const rollback = new Error("roll back the planner fixture");
        await database()
          .$transaction(async (tx) => {
            await tx.$executeRawUnsafe(seed);
            await tx.$executeRawUnsafe(`ANALYZE "${table}"`);
            const rows = await tx.$queryRaw<{ "QUERY PLAN": string }[]>(
              Prisma.sql`EXPLAIN ${statement}`,
            );
            plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
            throw rollback;
          })
          .catch((error: unknown) => {
            if (error !== rollback) throw error;
          });
        return plan;
      }

      /** @scenario "Each sweep delete finds its expired rows through an index" */
      it("reads the dispatched outbox through its age index", async () => {
        const plan = await planOf({
          table: "ProcessManagerOutbox",
          seed: `
            INSERT INTO "ProcessManagerOutbox" ("id", "processName", "projectId", "processKey",
              "tenantId", "messageKey", "intentType", "payload", "traceCarrier", "status",
              "nextAttemptAt", "dispatchedAt", "createdAt", "updatedAt")
            SELECT 'planner-' || n, '${processName}', 'project-1', 'key-' || n, 'tenant-1',
              'message-' || n, 'intent', '{}', '{}', 'dispatched', now(), now(), now(), now()
            FROM generate_series(1, ${liveRows}) AS n`,
          statement: dispatchedOutboxSweepDelete({ before, limit: 5_000 }),
        });

        expect(plan).toContain("ProcessManagerOutbox_dispatchedAt_idx");
        expect(plan).not.toContain('Seq Scan on "ProcessManagerOutbox"');
      });

      /** @scenario "Each sweep delete finds its expired rows through an index" */
      it("reads the consumed inbox through its age index", async () => {
        const plan = await planOf({
          table: "ProcessManagerInbox",
          seed: `
            INSERT INTO "ProcessManagerInbox" ("id", "processName", "projectId", "processKey",
              "tenantId", "sourceEventId", "consumedAt")
            SELECT 'planner-' || n, '${processName}', 'project-1', 'key-' || n, 'tenant-1',
              'event-' || n, now()
            FROM generate_series(1, ${liveRows}) AS n`,
          statement: consumedInboxSweepDelete({ before, limit: 5_000 }),
        });

        expect(plan).toContain("ProcessManagerInbox_consumedAt_idx");
        expect(plan).not.toContain('Seq Scan on "ProcessManagerInbox"');
      });
    });
  });
});
