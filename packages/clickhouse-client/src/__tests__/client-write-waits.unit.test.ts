/**
 * How long one write waits in all, with the real gate, admission and retry policy.
 * Specs: specs/analytics/clickhouse-concurrency-resilience.feature,
 * packages/clickhouse-client/specs/tracked-mutations.feature
 */
import type { LimiterStats } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ClickHouseQueryClient } from "../client.ts";
import {
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseStatementAdmission,
} from "../managed-client.ts";
import type { TrackedMutation } from "../mutationStatement.ts";
import { type OrganizationMoveState, OrganizationMoves } from "../organizationMoves.ts";
import type { InsertRequest, QueryDriver } from "../query.ts";
import { RetryPolicy } from "../retry.ts";
import { TenantGuard } from "../tenantGuard.ts";
import { ClickHouseMutationRunningError } from "../trackedMutations.ts";

vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms)),
}));

/** What an API process gives a write: below the 20 s our API's shortest client waits. */
const API_LIMIT_MS = 18_000;
const TENANT = "project_acme";
const OTHER_TENANT = "project_other";
const FREE: OrganizationMoveState = {
  organizationId: "org_acme",
  number: 1,
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
};
const HELD: OrganizationMoveState = { ...FREE, number: 2, phase: "held" };
const OPENED: OrganizationMoveState = { ...FREE, number: 3 };

class OverloadedError extends Error {
  constructor(readonly cause: unknown) {
    super("ClickHouse is overloaded.");
    this.name = "OverloadedError";
  }
}

class OverloadFactory extends ClickHouseOverloadErrorFactory {
  create({ cause }: { cause: unknown }): unknown {
    return new OverloadedError(cause);
  }
}

class SilentTelemetry extends ClickHouseManagedClientTelemetry {
  registerLimiter(_input: { instance: string; stats: () => LimiterStats }): void {}
  unregisterLimiter(_instance: string): void {}
  observeStatementWait(): void {}
  incrementStatementsShed(): void {}
}

const noRoom = () =>
  Object.assign(new Error("Too many simultaneous queries. Maximum: 100"), { code: "202" });

/** A server that refuses while it has no room, and otherwise takes `runsMs` for each insert. */
function serverOf({ runsMs = 0 }: { runsMs?: number } = {}) {
  const server = {
    hasRoom: true,
    /** The reads it still refuses, one after the other. */
    refusedReads: 0,
    reads: 0,
    tries: 0,
    stored: [] as string[][],
    commands: [] as string[],
  };
  const driver: QueryDriver = {
    async execute() {
      server.reads += 1;
      if (server.refusedReads > 0) {
        server.refusedReads -= 1;
        throw noRoom();
      }
      return { rows: [] };
    },
    async insert({ rows }) {
      server.tries += 1;
      if (!server.hasRoom) throw noRoom();
      await new Promise((resolve) => setTimeout(resolve, runsMs));
      server.stored.push(rows.map(({ id }) => String(id)));
    },
    async command({ sql }) {
      server.commands.push(sql);
    },
  };
  return { server, driver };
}

/** A process of one statement slot whose two organizations' writes a move can hold. */
function processOf({
  role,
  driver,
  statementWaitTimeoutMs,
  wakesLateMs = 0,
}: {
  role: "api" | "worker";
  driver: QueryDriver;
  statementWaitTimeoutMs?: number;
  /** How much later than asked a wait between two tries ends, as in a busy process. */
  wakesLateMs?: number;
}) {
  const moves = OrganizationMoves.create({
    staged: [
      { organizationId: "org_acme", label: "acme", url: "http://u:p@staged:8123/langwatch" },
    ],
    routes: new Map(),
    whileHeld: role === "worker" ? "refuse" : "wait",
  });
  moves.follow({ states: [FREE] });
  const client = new ClickHouseQueryClient({
    driver,
    tenantGuard: new TenantGuard(),
    limiter: new ClickHouseStatementAdmission({
      instance: `test-${Math.random().toString(36).slice(2)}`,
      maxConcurrent: 1,
      telemetry: new SilentTelemetry(),
      overloadErrorFactory: new OverloadFactory(),
      statementWaitTimeoutMs,
    }),
    // The longest waits the policy can draw: 1, 1.5, 2.5 and 4.5 seconds.
    retries: new RetryPolicy({
      random: () => 1,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms + wakesLateMs)),
    }),
    overloadErrorFactory: new OverloadFactory(),
    organizationOf: async (tenantId) => (tenantId === TENANT ? "org_acme" : "org_other"),
    moves,
    ...(role === "api" && { writeWaitsWithinMs: API_LIMIT_MS }),
  });
  const holdFor = (ms: number) => {
    moves.follow({ states: [HELD] });
    setTimeout(() => moves.follow({ states: [OPENED] }), ms);
  };
  return {
    client,
    holdFor,
    follow: (state: OrganizationMoveState) => moves.follow({ states: [state] }),
  };
}

/** As a process that stood still: its clock has gone on, and none of its timers fired yet. */
function standStill({ ms }: { ms: number }) {
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + ms);
  onTestFinished(() => clock.mockRestore());
}

const insertOf = (id: string, changes: Partial<InsertRequest> = {}): InsertRequest => ({
  tenantId: TENANT,
  table: "event_log",
  rows: [{ TenantId: changes.tenantId ?? TENANT, id }],
  settings: { async_insert: 1, wait_for_async_insert: 1, async_insert_deduplicate: 0 },
  ...changes,
});

const DELETE: TrackedMutation = {
  tenantId: TENANT,
  table: "stored_spans",
  change: "DELETE",
  where: "TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
  params: { tenantId: TENANT, traceIds: ["trace-1"] },
};

/** How a write ended, and how many milliseconds after its call. */
async function ending(write: Promise<void>) {
  const began = performance.now();
  const outcome = await write.then(
    () => "written",
    (error: unknown) => error,
  );
  return { outcome, afterMs: performance.now() - began };
}

describe("given an API process whose organization's writes are held", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the hold lasts longer than the insert may wait", () => {
    /** @scenario "A write that is still held at its limit is refused and not sent later" */
    it("refuses the insert as overloaded and stores no row after the hold", async () => {
      const { server, driver } = serverOf();
      const { client, holdFor } = processOf({ role: "api", driver });
      holdFor(10_000);

      const insert = ending(
        client.insert(insertOf("a", { waitsUntil: performance.now() + 5_000 })),
      );
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await insert).toEqual({ outcome: expect.any(OverloadedError), afterMs: 5_000 });
      expect([server.tries, server.stored]).toEqual([0, []]);
      const after = client.insert(insertOf("after"));
      await vi.advanceTimersByTimeAsync(0);
      await after;
      expect(server.stored).toEqual([["after"]]);
    });
  });

  describe("when the server has no room for the insert after the hold", () => {
    /** @scenario "All waits of one write in an API process share one limit" */
    it("refuses the insert as overloaded before its caller gives up, with no row stored", async () => {
      const { server, driver } = serverOf();
      const { client, holdFor } = processOf({ role: "api", driver });
      server.hasRoom = false;
      holdFor(15_000);

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(API_LIMIT_MS);
      server.hasRoom = true;
      await vi.advanceTimersByTimeAsync(60_000);

      const { outcome, afterMs } = await insert;
      expect(outcome).toBeInstanceOf(OverloadedError);
      expect(afterMs).toBeGreaterThan(15_000);
      expect(afterMs).toBeLessThanOrEqual(API_LIMIT_MS);
      expect(server.tries).toBe(3);
      expect(server.stored).toEqual([]);
    });
  });

  describe("when no statement slot is free after the hold", () => {
    /** @scenario "A write that was held waits for a statement slot only for the time left" */
    it("refuses the insert as overloaded once its own time is over", async () => {
      const { server, driver } = serverOf({ runsMs: 40_000 });
      const { client, holdFor } = processOf({ role: "api", driver });
      const running = ending(client.insert(insertOf("running", { tenantId: OTHER_TENANT })));
      await vi.advanceTimersByTimeAsync(0);
      holdFor(10_000);

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await insert).toEqual({
        outcome: expect.any(OverloadedError),
        afterMs: API_LIMIT_MS,
      });
      expect((await running).outcome).toBe("written");
      expect(server.stored).toEqual([["running"]]);
    });

    /** @scenario "An insert shares a statement only with one that waits no longer than it may" */
    it("refuses it in its own time and lets one that came later wait longer", async () => {
      const { server, driver } = serverOf({ runsMs: 15_000 });
      const { client } = processOf({ role: "api", driver });
      const running = ending(client.insert(insertOf("running", { table: "other_table" })));
      await vi.advanceTimersByTimeAsync(0);

      const later = ending(client.insert(insertOf("later")));
      // As one that was held for 13 seconds has it when it gets here.
      const waitsUntil = performance.now() + 5_000;
      const held = ending(client.insert(insertOf("held", { waitsUntil })));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await held).toEqual({ outcome: expect.any(OverloadedError), afterMs: 5_000 });
      expect([(await running).outcome, (await later).outcome]).toEqual(["written", "written"]);
      expect(server.stored).toEqual([["running"], ["later"]]);
    });
  });

  describe("when the process wakes up late from the wait before another try", () => {
    /** @scenario "A write is not sent when its process wakes up after its limit" */
    it("answers the server's refusal and does not send the insert again", async () => {
      const { server, driver } = serverOf();
      const { client } = processOf({ role: "api", driver, wakesLateMs: 2_000 });
      server.hasRoom = false;

      const waitsUntil = performance.now() + 2_000;
      const insert = ending(client.insert(insertOf("a", { waitsUntil })));
      await vi.advanceTimersByTimeAsync(500);
      server.hasRoom = true;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await insert).toEqual({ outcome: expect.any(OverloadedError), afterMs: 3_000 });
      expect([server.tries, server.stored]).toEqual([1, []]);
    });
  });

  describe("when the process wakes up late from the hold", () => {
    /** @scenario "A write is not sent when its process wakes up after its limit" */
    it("refuses the insert, though its organization may write again", async () => {
      const { server, driver } = serverOf();
      const { client, follow } = processOf({ role: "api", driver });
      follow(HELD);

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(1_000);
      standStill({ ms: API_LIMIT_MS + 1 });
      follow(OPENED);
      await vi.advanceTimersByTimeAsync(60_000);

      expect((await insert).outcome).toBeInstanceOf(OverloadedError);
      expect([server.tries, server.stored]).toEqual([0, []]);
    });

    /** @scenario "A write is not sent when its process wakes up after its limit" */
    it("does not send an insert again that the closed server refused", async () => {
      const { server, driver } = serverOf();
      const { client, follow } = processOf({ role: "api", driver });
      const way = "langwatch_move_acme_2";
      follow({ ...FREE, number: 2, writeDatabase: way });
      vi.spyOn(driver, "insert").mockImplementationOnce(async () => {
        follow(OPENED);
        standStill({ ms: API_LIMIT_MS + 1 });
        throw Object.assign(new Error(`Database ${way} does not exist`), { code: "81" });
      });

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(60_000);

      expect((await insert).outcome).toBeInstanceOf(OverloadedError);
      expect([server.tries, server.stored]).toEqual([0, []]);
    });
  });

  describe("when the server takes long to store the rows", () => {
    /** @scenario "The limit of a write's waits never cuts off a statement the server runs" */
    it("waits for the insert that runs, however late it began", async () => {
      const { server, driver } = serverOf({ runsMs: 25_000 });
      const { client, holdFor } = processOf({ role: "api", driver });
      holdFor(15_000);

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await insert).toEqual({ outcome: "written", afterMs: 40_000 });
      expect(server.stored).toEqual([["a"]]);
    });
  });

  describe("when a delete is asked for", () => {
    /** @scenario "A delete that was held waits for its end only for the time left" */
    it("says that the delete still runs before its caller gives up", async () => {
      const { server, driver } = serverOf();
      const { client, holdFor } = processOf({ role: "api", driver });
      holdFor(15_000);

      const asked = ending(client.mutate({ mutations: [DELETE] }));
      await vi.advanceTimersByTimeAsync(60_000);

      const { outcome, afterMs } = await asked;
      expect(outcome).toBeInstanceOf(ClickHouseMutationRunningError);
      expect(afterMs).toBeGreaterThan(15_000);
      expect(afterMs).toBeLessThanOrEqual(API_LIMIT_MS);
      expect(server.commands).toHaveLength(1);
    });

    /** @scenario "Asking whether deletes are done has the same limit" */
    it("says at once that a delete it cannot find in time may still run", async () => {
      const { server, driver } = serverOf();
      const { client } = processOf({ role: "api", driver, wakesLateMs: 1_900 });
      // Refused as often, the look alone takes 17.1 seconds.
      server.refusedReads = 4;
      const asked = ending(
        client.settleMutations({ mutations: [{ ...DELETE, requestId: "r-1" }] }),
      );
      await vi.advanceTimersByTimeAsync(60_000);

      const { outcome, afterMs } = await asked;
      expect(outcome).toBeInstanceOf(ClickHouseMutationRunningError);
      expect(afterMs).toBeGreaterThan(API_LIMIT_MS - 1_000);
      expect(afterMs).toBeLessThanOrEqual(API_LIMIT_MS);
    });

    /** @scenario "Asking whether deletes are done has the same limit" */
    it("does not look again when its process wakes up after the limit", async () => {
      const { server, driver } = serverOf();
      const { client } = processOf({ role: "api", driver });
      const asked = ending(
        client.settleMutations({ mutations: [{ ...DELETE, requestId: "r-1" }] }),
      );
      await vi.advanceTimersByTimeAsync(0);
      const readsBefore = server.reads;
      standStill({ ms: API_LIMIT_MS + 1 });
      await vi.advanceTimersByTimeAsync(60_000);

      expect((await asked).outcome).toBeInstanceOf(ClickHouseMutationRunningError);
      expect(readsBefore).toBeGreaterThan(0);
      expect(server.reads).toBe(readsBefore);
    });

    /** @scenario "Looking for an earlier delete takes from the same time" */
    it("counts the tries of the look before the delete that is held", async () => {
      const { server, driver } = serverOf();
      const { client, holdFor } = processOf({ role: "api", driver });
      server.refusedReads = 4;
      holdFor(40_000);

      const asked = ending(client.mutateOnce({ mutations: [{ ...DELETE, requestId: "r-1" }] }));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await asked).toEqual({
        outcome: expect.any(OverloadedError),
        afterMs: API_LIMIT_MS,
      });
      expect(server.commands).toEqual([]);
    });
  });
});

describe("given an API process too busy to end a wait in time", () => {
  /** @scenario "A write is not sent when its process wakes up after its limit" */
  it("refuses the insert whose slot comes after its limit", async () => {
    const { server, driver } = serverOf({ runsMs: 30 });
    const { client } = processOf({ role: "api", driver });
    const running = client.insert(insertOf("running", { table: "other_table" }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(server.tries).toBe(1);

    const began = performance.now();
    const late = ending(client.insert(insertOf("late", { waitsUntil: began + 60 })));
    await new Promise((resolve) => setImmediate(resolve));
    // Both timers are due when it ends, and the one of the slot fires first.
    while (performance.now() < began + 100);
    await running;

    expect((await late).outcome).toBeInstanceOf(OverloadedError);
    expect(server.stored).toEqual([["running"]]);
  });
});

describe("given a write that has used all the time it may wait", () => {
  /** @scenario "A write with no time left still runs where it need not wait" */
  it("runs once where a slot is free and the server has room", async () => {
    const { server, driver } = serverOf();
    const { client } = processOf({ role: "api", driver });

    await client.insert(insertOf("a", { waitsUntil: performance.now() - 1 }));

    expect(server.stored).toEqual([["a"]]);
  });

  /** @scenario "A write with no time left is refused where it would have to wait" */
  it("is refused where the slot is taken, also when that comes free before the timer", async () => {
    const { server, driver } = serverOf({ runsMs: 30 });
    const { client } = processOf({ role: "api", driver });
    const running = client.insert(insertOf("running", { table: "other_table" }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(server.tries).toBe(1);
    // Now the slot comes free before any timer that starts from here.
    const began = performance.now();
    while (performance.now() < began + 60);

    const late = ending(client.insert(insertOf("late", { waitsUntil: began })));
    await running;

    expect((await late).outcome).toBeInstanceOf(OverloadedError);
    expect(server.stored).toEqual([["running"]]);
  });

  /** @scenario "A write with no time left is refused where it would have to wait" */
  it("is refused where an insert of the same moment takes the last slot of both kinds", async () => {
    const admission = new ClickHouseStatementAdmission({
      instance: "test-both-lanes",
      maxConcurrent: 4,
      reserveShare: 0.25,
      telemetry: new SilentTelemetry(),
      overloadErrorFactory: new OverloadFactory(),
    });
    let endReads = () => {};
    const readsMayEnd = new Promise<void>((resolve) => (endReads = resolve));
    const reads = [1, 2, 3].map(() =>
      admission.run({ operation: "query", task: () => readsMayEnd }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(admission.laneStats()).toEqual([
      { lane: "insert", inFlight: 0, queued: 0 },
      { lane: "read", inFlight: 3, queued: 0 },
    ]);
    const sent: string[] = [];
    const insert = (id: string, waitsUntil?: number) =>
      admission.run({ operation: "insert", waitsUntil, task: async () => void sent.push(id) });

    const first = insert("first");
    const late = ending(insert("late", performance.now() - 1));
    await first;

    expect((await late).outcome).toBeInstanceOf(OverloadedError);
    expect(sent).toEqual(["first"]);
    endReads();
    await Promise.all(reads);
  });
});

describe("given a worker and a server that has no room for a statement", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when an insert waits for a slot first", () => {
    /** @scenario "A worker's write keeps the full time of each wait" */
    it("sends it as often as any statement and answers the server's own refusal", async () => {
      const { server, driver } = serverOf({ runsMs: 15_000 });
      const { client } = processOf({ role: "worker", driver });
      const running = client.insert(insertOf("running", { table: "other_table" }));
      await vi.advanceTimersByTimeAsync(0);
      server.hasRoom = false;

      const insert = ending(client.insert(insertOf("a")));
      await vi.advanceTimersByTimeAsync(60_000);
      await running;

      const { outcome, afterMs } = await insert;
      expect(outcome).toMatchObject({ code: "202" });
      expect(afterMs).toBe(24_500);
      expect(server.tries).toBe(1 + 5);
    });
  });
});
