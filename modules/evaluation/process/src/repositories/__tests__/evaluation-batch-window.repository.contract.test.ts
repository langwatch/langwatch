import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The batch window store's contract, run against the memory twin always and the Postgres one
 * when `LANGWATCH_TEST_DATABASE_URL` names a test database. ADR-261.
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { BATCH_STALE_REASON } from "../../rules/evaluation-batch.rules.ts";
import {
  BATCH_WINDOWS_ENDING_LIMIT,
  type EvaluationBatchWindowRepository,
} from "../evaluation-batch-window.repository.ts";
import { MemoryEvaluationBatchWindowRepository } from "../memory/memory.evaluation-batch-window.repository.ts";
import { PrismaEvaluationBatchWindowRepository } from "../prisma/prisma.evaluation-batch-window.repository.ts";

const HOUR_MS = 3_600_000;
const END = Date.parse("2026-12-18T00:00:00.000Z");

type Backend = Readonly<{ repository: () => EvaluationBatchWindowRepository; projectId: string }>;

function contractCases(backend: Backend): void {
  const monitorId = `monitor-${randomUUID()}`;
  const keyOf = (periodEndMs: number, monitor = monitorId) => ({
    projectId: backend.projectId,
    monitorId: monitor,
    periodEndMs,
  });
  const claim = (periodEndMs: number, monitor = monitorId) =>
    backend.repository().claim({
      ...keyOf(periodEndMs, monitor),
      periodStartMs: periodEndMs - 24 * HOUR_MS,
      nowMs: periodEndMs + 1_000,
    });
  const reclaimCrashed = (monitor: string) =>
    backend.repository().reclaimCrashed({
      ...keyOf(END, monitor),
      periodStartMs: END - 48 * HOUR_MS,
      nowMs: END + 4 * HOUR_MS,
      crashError: BATCH_STALE_REASON,
    });

  /** @scenario "The memory and Postgres batch window stores answer alike" */
  it("claims a window end once and lists the windows newest first", async () => {
    expect(await claim(END - 24 * HOUR_MS)).toBe(true);
    expect(await claim(END)).toBe(true);
    expect(await claim(END)).toBe(false);
    await backend.repository().finish({
      ...keyOf(END),
      status: "capped",
      matched: 312,
      sent: 120,
      error: null,
      nowMs: END + 60_000,
    });

    const recent = await backend
      .repository()
      .findRecent({ projectId: backend.projectId, monitorId, limit: 10 });

    expect(recent.map((window) => window.periodEndMs)).toEqual([END, END - 24 * HOUR_MS]);
    expect(recent[0]).toMatchObject({
      status: "capped",
      matched: 312,
      sent: 120,
      periodStartMs: END - 24 * HOUR_MS,
      finishedAtMs: END + 60_000,
    });
    expect(recent[1]).toMatchObject({ status: "running", finishedAtMs: null });
  });

  it("reads each evaluation's latest end and its earliest window across projects", async () => {
    const other = `monitor-${randomUUID()}`;
    await claim(END - HOUR_MS, other);
    await claim(END - 2 * HOUR_MS, other);

    const latest = await backend
      .repository()
      .findLatestEnds({ monitorIds: [other, `monitor-${randomUUID()}`] });

    expect(latest).toEqual([
      {
        monitorId: other,
        periodEndMs: END - HOUR_MS,
        earliest: {
          periodStartMs: END - 26 * HOUR_MS,
          periodEndMs: END - 2 * HOUR_MS,
          status: "running",
          error: null,
        },
      },
    ]);
  });

  /** @scenario "A first window a crash left failed is read again" */
  it("claims a crashed window again once, from its new start, whatever its reason says", async () => {
    const monitor = `monitor-${randomUUID()}`;
    await claim(END, monitor);
    const reclaim = () => reclaimCrashed(monitor);
    expect(await reclaim()).toBe(false);

    await backend.repository().failStale({
      monitorIds: [monitor],
      beforeMs: END + 2 * HOUR_MS,
      error: "Any words at all",
      nowMs: END + 3 * HOUR_MS,
    });

    expect(await reclaim()).toBe(true);
    expect(await reclaim()).toBe(false);
    const [window] = await backend
      .repository()
      .findRecent({ projectId: backend.projectId, monitorId: monitor, limit: 1 });
    expect(window).toMatchObject({
      status: "running",
      error: null,
      periodStartMs: END - 48 * HOUR_MS,
      startedAtMs: END + 4 * HOUR_MS,
      finishedAtMs: null,
    });
  });

  /** @scenario "A first window a crash left failed is read again" */
  it("claims again a crash an earlier release stored as failed, and no other failure", async () => {
    const failWith = async (monitor: string, error: string) => {
      await claim(END, monitor);
      await backend.repository().finish({
        ...keyOf(END, monitor),
        status: "failed",
        matched: 0,
        sent: 0,
        error,
        nowMs: END + HOUR_MS,
      });
    };
    const crashed = `monitor-${randomUUID()}`;
    const failed = `monitor-${randomUUID()}`;
    await failWith(crashed, BATCH_STALE_REASON);
    await failWith(failed, "The query is not valid");

    expect(await reclaimCrashed(crashed)).toBe(true);
    expect(await reclaimCrashed(failed)).toBe(false);
  });

  it("frees a released window for the next claim and marks a stale running one crashed", async () => {
    const monitor = `monitor-${randomUUID()}`;
    await claim(END, monitor);
    await backend.repository().release(keyOf(END, monitor));
    expect(await claim(END, monitor)).toBe(true);

    await backend.repository().failStale({
      monitorIds: [monitor],
      beforeMs: END + 2 * HOUR_MS,
      error: "The window stopped before it finished",
      nowMs: END + 3 * HOUR_MS,
    });

    const [window] = await backend
      .repository()
      .findRecent({ projectId: backend.projectId, monitorId: monitor, limit: 1 });
    expect(window).toMatchObject({
      status: "crashed",
      error: "The window stopped before it finished",
    });
  });

  /** @scenario "The memory and Postgres batch window stores list the finished windows not reported yet" */
  it("lists finished windows not reported since a time, oldest first, until marked", async () => {
    const monitor = `monitor-${randomUUID()}`;
    const finishAt = async (periodEndMs: number, nowMs: number) => {
      await claim(periodEndMs, monitor);
      await backend.repository().finish({
        ...keyOf(periodEndMs, monitor),
        status: "judged",
        matched: 2,
        sent: 2,
        error: null,
        nowMs,
      });
    };
    await finishAt(END - 2 * HOUR_MS, END - HOUR_MS);
    await finishAt(END - HOUR_MS, END);
    await finishAt(END, END + HOUR_MS);
    await claim(END + HOUR_MS, monitor);

    const unreported = () =>
      backend.repository().findUnreported({ monitorIds: [monitor], finishedSinceMs: END });
    expect((await unreported()).map((window) => window.periodEndMs)).toEqual([END - HOUR_MS, END]);
    expect((await unreported())[0]).toMatchObject({
      projectId: backend.projectId,
      monitorId: monitor,
      status: "judged",
      sent: 2,
      finishedAtMs: END,
    });

    await backend.repository().markReported({ ...keyOf(END - HOUR_MS, monitor), nowMs: END });

    expect((await unreported()).map((window) => window.periodEndMs)).toEqual([END]);
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("reads a window's late traces from its claim until a run marks it", async () => {
    const monitor = `monitor-${randomUUID()}`;
    for (const hours of [1, 0]) await claim(END - hours * HOUR_MS, monitor);
    const read = async () => {
      const input = { projectId: backend.projectId, monitorId: monitor, afterMs: 0 };
      return backend.repository().findEndingAfter(input);
    };
    const before = await read();
    expect(before.map((row) => row.lateReadAtMs)).toEqual(before.map((row) => row.startedAtMs));

    await backend.repository().markLateRead({
      projectId: backend.projectId,
      monitorId: monitor,
      periodEndsMs: [END],
      readAtMs: END + 5 * HOUR_MS,
    });

    expect(await read()).toEqual([before[0], { ...before[1], lateReadAtMs: END + 5 * HOUR_MS }]);
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("lists the windows ending after a time, oldest first, and adds items to one", async () => {
    const monitor = `monitor-${randomUUID()}`;
    for (const hours of [2, 1, 0]) await claim(END - hours * HOUR_MS, monitor);
    await backend.repository().finish({
      ...keyOf(END, monitor),
      status: "capped",
      matched: 5,
      sent: 3,
      error: null,
      nowMs: END + HOUR_MS,
    });
    const ending = () =>
      backend.repository().findEndingAfter({
        projectId: backend.projectId,
        monitorId: monitor,
        afterMs: END - 2 * HOUR_MS,
      });
    const before = await ending();
    expect(before.map((window) => window.periodEndMs)).toEqual([END - HOUR_MS, END]);

    await backend.repository().markReported({ ...keyOf(END, monitor), nowMs: END + HOUR_MS });
    const add = (items: string[]) =>
      backend.repository().addLateItems({
        ...keyOf(END, monitor),
        items,
        byConversation: false,
      });

    expect(await add(["trace-1", "trace-2"])).toBe(2);

    expect(await ending()).toEqual([
      before[0],
      { ...before[1], matched: 7, sent: 5, byConversation: false },
    ]);
    expect(
      await backend.repository().findUnreported({ monitorIds: [monitor], finishedSinceMs: 0 }),
    ).toEqual([]);

    expect(await add(["trace-2", "trace-3", "trace-3"])).toBe(1);
    expect(await add([])).toBe(0);
    expect((await ending())[1]).toMatchObject({ matched: 8, sent: 6 });
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("names the late items a window holds, one it counted already kept without a count", async () => {
    const monitor = `monitor-${randomUUID()}`;
    for (const hours of [2, 1, 0]) await claim(END - hours * HOUR_MS, monitor);
    const add = (periodEndMs: number, items: string[], uncounted: string[] = []) =>
      backend
        .repository()
        .addLateItems({ ...keyOf(periodEndMs, monitor), items, uncounted, byConversation: true });

    expect(await add(END - 2 * HOUR_MS, ["trace:1"])).toBe(1);
    expect(await add(END, ["conversation:a"], ["conversation:b"])).toBe(1);
    expect(await add(END, ["conversation:b"])).toBe(0);
    expect(await add(END, [], ["conversation:a", "conversation:c"])).toBe(0);

    const held = await backend.repository().findLateItems(keyOf(END, monitor));
    expect(held.toSorted()).toEqual(["conversation:a", "conversation:b", "conversation:c"]);
    expect(await backend.repository().findLateItems(keyOf(END - HOUR_MS, monitor))).toEqual([]);
    const key = { projectId: backend.projectId, monitorId: monitor };
    const endsAfter = (afterMs: number) =>
      backend.repository().findEndsWithLateItems({ ...key, afterMs });
    expect(await endsAfter(0)).toEqual([END - 2 * HOUR_MS, END]);
    expect(await endsAfter(END - 2 * HOUR_MS)).toEqual([END]);
    const [latest] = await backend.repository().findRecent({ ...key, limit: 1 });
    expect(latest).toMatchObject({ matched: 1, sent: 1 });
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("keeps where a full late read stopped until the window is marked read", async () => {
    const monitor = `monitor-${randomUUID()}`;
    await claim(END, monitor);
    const read = async () => {
      const input = { projectId: backend.projectId, monitorId: monitor, afterMs: 0 };
      return (await backend.repository().findEndingAfter(input))[0]!;
    };
    const before = await read();
    expect(before.lateCursor).toBeNull();
    const cursor = { afterTraceId: "trace-9", sinceMs: END + 5 * HOUR_MS };

    await backend.repository().saveLateCursor({ ...keyOf(END, monitor), cursor });
    expect(await read()).toEqual({ ...before, lateCursor: cursor });

    await backend.repository().markLateRead({
      projectId: backend.projectId,
      monitorId: monitor,
      periodEndsMs: [END],
      readAtMs: cursor.sinceMs,
    });
    expect(await read()).toEqual({ ...before, lateReadAtMs: cursor.sinceMs });
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("keeps the unit a window was claimed with when late items are added", async () => {
    const monitor = `monitor-${randomUUID()}`;
    const claimAs = { ...keyOf(END, monitor), periodStartMs: END - HOUR_MS, nowMs: END };
    await backend.repository().claim({ ...claimAs, byConversation: true });
    const late = { ...keyOf(END, monitor), items: ["conversation-1"], byConversation: false };
    await backend.repository().addLateItems(late);

    const [window] = await backend
      .repository()
      .findRecent({ projectId: backend.projectId, monitorId: monitor, limit: 1 });
    expect(window).toMatchObject({ byConversation: true, sent: 1 });
  });

  /** @scenario "The memory and Postgres batch window stores name each window's unit alike" */
  it("names what each window of a range counts, each evaluation's oldest first", async () => {
    const [first, second] = [`monitor-a-${randomUUID()}`, `monitor-b-${randomUUID()}`];
    const claimAs = (key: ReturnType<typeof keyOf>, byConversation?: boolean) =>
      backend.repository().claim({
        ...key,
        periodStartMs: key.periodEndMs - HOUR_MS,
        nowMs: key.periodEndMs,
        byConversation,
      });
    await claimAs(keyOf(END, second), true);
    await claimAs(keyOf(END, first), true);
    await claimAs(keyOf(END - HOUR_MS, first));
    await claimAs(keyOf(END - 2 * HOUR_MS, first), true);
    await claimAs(keyOf(END + HOUR_MS, first), true);

    const units = await backend.repository().findUnits({
      projectId: backend.projectId,
      monitorIds: [second, first],
      afterMs: END - 2 * HOUR_MS,
      untilMs: END,
    });

    expect(units).toEqual([
      { monitorId: first, periodEndMs: END - HOUR_MS, byConversation: null },
      { monitorId: first, periodEndMs: END, byConversation: true },
      { monitorId: second, periodEndMs: END, byConversation: true },
    ]);
  });

  /** @scenario "The memory and Postgres batch window stores add late items alike" */
  it("gives the earliest windows first when more end after a time than one read gives", async () => {
    const monitor = `monitor-${randomUUID()}`;
    const ends = Array.from({ length: BATCH_WINDOWS_ENDING_LIMIT + 1 }, (_, i) => END + i * 1_000);
    for (let at = 0; at < ends.length; at += 50) {
      await Promise.all(ends.slice(at, at + 50).map((end) => claim(end, monitor)));
    }
    const endingAfter = async (afterMs: number) => {
      const input = { projectId: backend.projectId, monitorId: monitor, afterMs };
      return (await backend.repository().findEndingAfter(input)).map((row) => row.periodEndMs);
    };

    const page = await endingAfter(END - 1);
    expect(page).toEqual(ends.slice(0, BATCH_WINDOWS_ENDING_LIMIT));
    expect(await endingAfter(page.at(-1)!)).toEqual(ends.slice(BATCH_WINDOWS_ENDING_LIMIT));
  });
}

describe("given the memory batch window store", () => {
  let repository: MemoryEvaluationBatchWindowRepository;

  beforeEach(() => {
    repository ??= MemoryEvaluationBatchWindowRepository.create();
  });

  contractCases({ repository: () => repository, projectId: "project-1" });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("evaluation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres batch window store", () => {
  const projectId = `project-batch-window-${randomUUID()}`;

  afterAll(async () => {
    await cleanupTestRows(database(), [["onlineEvaluationBatchWindow", { projectId }]]);
  });

  contractCases({
    repository: () => PrismaEvaluationBatchWindowRepository.create({ prisma: database() }),
    projectId,
  });
});
