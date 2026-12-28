/**
 * A private ClickHouse that accepts a connection and never answers: the driver's socket
 * timeout is the only answer, so it fails once, and it never holds the shared slots.
 * Spec: specs/private-dataplane/clickhouse-routing.feature
 */
import { AcquireAbortedError, type LimiterStats } from "@langwatch/limiter";
import { describe, expect, it, vi } from "vitest";

import { ClickHouseQueryClient, ClickHouseUnavailableErrorFactory } from "../client.ts";
import { detectColdScan } from "../coldScanDetector.ts";
import {
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseStatementAdmission,
} from "../managed-client.ts";
import type { InsertRequest, QueryDriver, QueryRequest } from "../query.ts";
import { RetryPolicy } from "../retry.ts";
import { StatementReporter, type StatementMetrics } from "../statementReporting.ts";
import { TenantGuard } from "../tenantGuard.ts";

class Unavailable extends Error {
  readonly code = "clickhouse_unavailable";
  constructor(readonly reason: Error) {
    super("Database temporarily unavailable");
  }
}

class UnavailableFactory extends ClickHouseUnavailableErrorFactory {
  create({ cause }: { cause: Error }): unknown {
    return new Unavailable(cause);
  }
}

class Overloaded extends Error {
  readonly code = "clickhouse_overloaded";
}

class OverloadFactory extends ClickHouseOverloadErrorFactory {
  create(): unknown {
    return new Overloaded("Too many queries in flight");
  }
}

class SilentTelemetry extends ClickHouseManagedClientTelemetry {
  registerLimiter(_input: { instance: string; stats: () => LimiterStats }): void {}
  unregisterLimiter(_instance: string): void {}
  observeStatementWait(): void {}
  incrementStatementsShed(): void {}
}

const PRIVATE_ORG = "org123";
const PRIVATE_PROJECT = "project_private";
const SHARED_PROJECT = "project_shared";

const tenantSetRead: QueryRequest = {
  tenantId: PRIVATE_PROJECT,
  tenantIds: [PRIVATE_PROJECT],
  sql: "SELECT TraceId FROM trace_summaries WHERE TenantId IN ({tenant0:String})",
  params: { tenant0: PRIVATE_PROJECT },
};

const readFor = (tenantId: string): QueryRequest => ({
  tenantId,
  sql: "SELECT TraceId FROM trace_summaries WHERE TenantId = {tenantId:String}",
  params: { tenantId },
});

const admission = ({ instance }: { instance: string }) =>
  new ClickHouseStatementAdmission({
    instance,
    maxConcurrent: 2,
    telemetry: new SilentTelemetry(),
    overloadErrorFactory: new OverloadFactory(),
    statementWaitTimeoutMs: 50,
  });

const neverRuns = (): Promise<never> => Promise.reject(new Error("not part of this case"));

/** The vendor client's own answer when a socket sat idle for its whole request timeout. */
const socketTimeout = () => new Error("Timeout error.");

const failureOf = (pending: Promise<unknown>): Promise<unknown> =>
  pending.then(
    () => new Error("expected the statement to fail"),
    (error: unknown) => error,
  );

describe("ClickHouseQueryClient", () => {
  describe("given a private ClickHouse that accepts the connection and never answers", () => {
    /** @scenario "A read whose ClickHouse never answers fails once as clickhouse_unavailable" */
    it("fails the read after one attempt as clickhouse_unavailable, keeping the timeout", async () => {
      const timeout = socketTimeout();
      const execute = vi.fn(() => Promise.reject(timeout));
      const client = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: { execute, insert: neverRuns, command: neverRuns },
        retries: new RetryPolicy({ sleep: () => Promise.resolve() }),
        unavailableErrorFactory: new UnavailableFactory(),
      });

      const failure = await failureOf(client.query(readFor(PRIVATE_PROJECT)));

      expect(execute).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: "clickhouse_unavailable", reason: timeout });
    });
  });

  describe("given a private ClickHouse that never answers a command", () => {
    /** @scenario "A command whose ClickHouse never answers fails after one attempt" */
    it("fails the command after one attempt with the driver's own timeout", async () => {
      const timeout = socketTimeout();
      const command = vi.fn(() => Promise.reject(timeout));
      const client = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: { execute: neverRuns, insert: neverRuns, command },
        retries: new RetryPolicy({ sleep: () => Promise.resolve() }),
        unavailableErrorFactory: new UnavailableFactory(),
      });

      const failure = await failureOf(
        client.command({
          ...readFor(PRIVATE_PROJECT),
          sql: "ALTER TABLE trace_summaries DELETE WHERE TenantId = {tenantId:String}",
        }),
      );

      expect(command).toHaveBeenCalledTimes(1);
      expect(failure).toBe(timeout);
    });
  });

  describe("given a private ClickHouse whose reads hang and fill every slot a target may hold", () => {
    const hungClient = () => {
      const driver: QueryDriver = {
        execute: <Row>(request: QueryRequest) =>
          request.tenantId === PRIVATE_PROJECT
            ? new Promise<never>(() => undefined)
            : Promise.resolve({ rows: [{ TraceId: "trace_1" }] as Row[] }),
        insert: (request: InsertRequest) =>
          request.tenantId === PRIVATE_PROJECT
            ? new Promise<never>(() => undefined)
            : Promise.resolve(),
        command: (request: QueryRequest) =>
          request.tenantId === PRIVATE_PROJECT
            ? new Promise<never>(() => undefined)
            : Promise.resolve(),
      };
      return new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver,
        limiter: admission({ instance: "routed" }),
        privateTargetLimiter: ({ target }) => admission({ instance: target }),
        privateRoutes: new Map([[PRIVATE_ORG, "http://private.clickhouse:8123"]]),
        organizationOf: (tenantId) =>
          Promise.resolve(tenantId === PRIVATE_PROJECT ? PRIVATE_ORG : "org_shared"),
        routeTenantSet: ({ tenantIds }) =>
          Promise.resolve(
            tenantIds.includes(PRIVATE_PROJECT)
              ? {
                  kind: "private",
                  organizationId: PRIVATE_ORG,
                  url: "http://private.clickhouse:8123",
                }
              : { kind: "shared" },
          ),
      });
    };

    const hangPrivateReads = ({
      client,
      request,
    }: {
      client: ClickHouseQueryClient;
      request: QueryRequest;
    }) => {
      for (let index = 0; index < 2; index++) void client.query(request).catch(() => undefined);
      // Lets both reads take their slots before the read under test asks for one.
      return new Promise((resolve) => setImmediate(resolve));
    };

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("admits a shared project's read at once and answers it", async () => {
      const client = hungClient();
      await hangPrivateReads({ client, request: readFor(PRIVATE_PROJECT) });

      const answer = await client.query(readFor(SHARED_PROJECT));

      expect(answer.rows).toEqual([{ TraceId: "trace_1" }]);
    });

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("refuses the private organisation's next read as clickhouse_overloaded", async () => {
      const client = hungClient();
      await hangPrivateReads({ client, request: readFor(PRIVATE_PROJECT) });

      const failure = await failureOf(client.query(readFor(PRIVATE_PROJECT)));

      expect(failure).toMatchObject({ code: "clickhouse_overloaded" });
    });

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("counts a read naming the organisation against the organisation's own slots", async () => {
      const client = hungClient();
      await hangPrivateReads({ client, request: readFor(PRIVATE_PROJECT) });

      const failure = await failureOf(
        client.query({ ...readFor(SHARED_PROJECT), organizationId: PRIVATE_ORG }),
      );
      const shared = await client.query(readFor(SHARED_PROJECT));

      expect(failure).toMatchObject({ code: "clickhouse_overloaded" });
      expect(shared.rows).toEqual([{ TraceId: "trace_1" }]);
    });

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("counts a tenant-set read against the organisation's own slots", async () => {
      const client = hungClient();
      await hangPrivateReads({
        client,
        request: tenantSetRead,
      });

      const failure = await failureOf(client.query(tenantSetRead));
      const shared = await client.query(readFor(SHARED_PROJECT));

      expect(failure).toMatchObject({ code: "clickhouse_overloaded" });
      expect(shared.rows).toEqual([{ TraceId: "trace_1" }]);
    });

    const insertFor = (tenantId: string): InsertRequest => ({
      tenantId,
      table: "stored_spans",
      rows: [{ TenantId: tenantId, SpanId: "span_1" }],
      settings: { async_insert: 1, wait_for_async_insert: 1, async_insert_deduplicate: 0 },
    });
    const commandFor = (tenantId: string): QueryRequest => ({
      tenantId,
      sql: "ALTER TABLE stored_spans DELETE WHERE TenantId = {tenantId:String}",
      params: { tenantId },
    });

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("admits a shared project's insert at once while the private one's inserts hang", async () => {
      const client = hungClient();
      for (let index = 0; index < 4; index++) {
        void client.insert(insertFor(PRIVATE_PROJECT)).catch(() => undefined);
      }
      await new Promise((resolve) => setImmediate(resolve));

      await expect(client.insert(insertFor(SHARED_PROJECT))).resolves.toBeUndefined();
      expect(await failureOf(client.insert(insertFor(PRIVATE_PROJECT)))).toMatchObject({
        code: "clickhouse_overloaded",
      });
    });

    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("admits a shared project's command at once while the private one's commands hang", async () => {
      const client = hungClient();
      for (let index = 0; index < 2; index++) {
        void client.command(commandFor(PRIVATE_PROJECT)).catch(() => undefined);
      }
      await new Promise((resolve) => setImmediate(resolve));

      await expect(client.command(commandFor(SHARED_PROJECT))).resolves.toBeUndefined();
      expect(await failureOf(client.command(commandFor(PRIVATE_PROJECT)))).toMatchObject({
        code: "clickhouse_overloaded",
      });
    });
  });

  describe("given inserts for a private and a shared project that wait for a slot", () => {
    /** @scenario "A private ClickHouse that hangs leaves the shared statement slots free" */
    it("coalesces each target's inserts on their own, never rows from two targets in one statement", async () => {
      const sent: InsertRequest[] = [];
      const gates: (() => void)[] = [];
      const client = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: {
          execute: neverRuns,
          command: neverRuns,
          insert: (request) => {
            sent.push(request);
            return new Promise<void>((resolve) => gates.push(resolve));
          },
        },
        limiter: admission({ instance: "routed" }),
        privateTargetLimiter: ({ target }) => admission({ instance: target }),
        privateRoutes: new Map([[PRIVATE_ORG, "http://private.clickhouse:8123"]]),
        organizationOf: (tenantId) =>
          Promise.resolve(tenantId === PRIVATE_PROJECT ? PRIVATE_ORG : "org_shared"),
      });
      const asyncInsert = (tenantId: string, spanId: string): InsertRequest => ({
        tenantId,
        table: "stored_spans",
        rows: [{ TenantId: tenantId, SpanId: spanId }],
        settings: { async_insert: 1, wait_for_async_insert: 1, async_insert_deduplicate: 0 },
      });
      const settle = () => new Promise((resolve) => setImmediate(resolve));

      // One insert per target takes its insert slot; the rest wait and coalesce.
      const first = [PRIVATE_PROJECT, SHARED_PROJECT].map((tenant) =>
        client.insert(asyncInsert(tenant, "span_0")),
      );
      await settle();
      const waiting = [1, 2].flatMap((index) =>
        [PRIVATE_PROJECT, SHARED_PROJECT].map((tenant) =>
          client.insert(asyncInsert(tenant, `span_${index}`)),
        ),
      );
      await settle();
      const all = Promise.all([...first, ...waiting]);
      await releaseUntilSent({ sent, gates, statements: 4 });
      await all;

      const tenantsPerStatement = sent.map(
        (request) => new Set(request.rows.map((row) => row.TenantId)).size,
      );
      expect(tenantsPerStatement.every((count) => count === 1)).toBe(true);
      expect(
        sent.map((request) => request.rows.length).toSorted((left, right) => left - right),
      ).toEqual([1, 1, 2, 2]);
    });
  });

  describe("given a read cancelled before its route is looked up", () => {
    /** @scenario "A cancelled read is refused before its route is looked up" */
    it("is refused by its slot without waiting for the directory", async () => {
      const lookups: string[] = [];
      const executed: QueryRequest[] = [];
      const client = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: {
          execute: (request) => {
            executed.push(request);
            return neverRuns();
          },
          insert: neverRuns,
          command: neverRuns,
        },
        limiter: admission({ instance: "routed" }),
        privateTargetLimiter: ({ target }) => admission({ instance: target }),
        privateRoutes: new Map([[PRIVATE_ORG, "http://private.clickhouse:8123"]]),
        organizationOf: (tenantId) => {
          lookups.push(tenantId);
          return new Promise<string>(() => undefined);
        },
      });
      const cancelled = new AbortController();
      cancelled.abort();

      await expect(
        client.query({ ...readFor(PRIVATE_PROJECT), signal: cancelled.signal }),
      ).rejects.toBeInstanceOf(AcquireAbortedError);
      expect(executed).toEqual([]);
      expect(lookups).toEqual([]);
    });
  });

  describe("given a read whose route lookup is refused", () => {
    /** @scenario "A read whose route lookup is refused is still reported" */
    it("reports the refusal as an error outcome before it reaches the caller", async () => {
      const counts: Parameters<StatementMetrics["incrementCount"]>[0][] = [];
      const warned: { fields: Record<string, unknown>; message: string }[] = [];
      const outcomes = {
        debug: () => undefined,
        warn: (fields: Record<string, unknown>, message: string) =>
          warned.push({ fields, message }),
        error: () => undefined,
      };
      const refusal = new Error("tenant directory unreachable");
      const client = new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: { execute: neverRuns, insert: neverRuns, command: neverRuns },
        limiter: admission({ instance: "routed" }),
        privateTargetLimiter: ({ target }) => admission({ instance: target }),
        privateRoutes: new Map([[PRIVATE_ORG, "http://private.clickhouse:8123"]]),
        organizationOf: () => Promise.reject(refusal),
        reporter: new StatementReporter({
          metrics: {
            observeDuration: () => undefined,
            incrementCount: (input) => counts.push(input),
          },
          outcomeLogger: outcomes,
          noticeLogger: outcomes,
          detectColdScan,
        }),
      });

      const failure = await failureOf(client.query(readFor(PRIVATE_PROJECT)));

      expect(failure).toBe(refusal);
      expect(counts).toEqual([{ queryType: "SELECT", target: "unresolved", outcome: "error" }]);
      expect(warned).toEqual([
        {
          message: "ClickHouse query failed",
          fields: expect.objectContaining({
            operation: "query",
            cluster: "unresolved",
            queryError: refusal,
          }),
        },
      ]);
    });
  });
});

async function releaseUntilSent({
  sent,
  gates,
  statements,
}: {
  sent: readonly InsertRequest[];
  gates: (() => void)[];
  statements: number;
}): Promise<void> {
  while (sent.length < statements || gates.length > 0) {
    for (const release of gates.splice(0, gates.length)) release();
    await new Promise((resolve) => setImmediate(resolve));
  }
}
