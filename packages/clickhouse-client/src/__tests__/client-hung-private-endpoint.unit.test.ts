/**
 * A private ClickHouse that accepts a connection and never answers: the driver's socket
 * timeout is the only answer, so it fails once, and it never holds the shared slots.
 * Spec: specs/private-dataplane/clickhouse-routing.feature
 */
import type { LimiterStats } from "@langwatch/limiter";
import { describe, expect, it, vi } from "vitest";

import { ClickHouseQueryClient, ClickHouseUnavailableErrorFactory } from "../client.ts";
import {
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseStatementAdmission,
} from "../managed-client.ts";
import type { QueryDriver, QueryRequest } from "../query.ts";
import { RetryPolicy } from "../retry.ts";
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
        insert: neverRuns,
        command: neverRuns,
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
  });
});
