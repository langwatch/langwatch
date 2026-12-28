/**
 * @vitest-environment node
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { AcquireAbortedError } from "@langwatch/limiter";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClickHouseConfigService } from "../config.ts";
import { ClickHouseConnection } from "../connection.ts";
import type { QueryRequest } from "../query.ts";
import { REPLICA_COUNT_QUERY } from "../quorum.ts";
import { routingDriver } from "../routingDriver.ts";
import { createTenantRouter, parseRoutingTable } from "../tenancy.ts";
import { THREAD_CAP_QUERY } from "../threadCap.ts";

interface Sent {
  readonly query?: string;
  readonly table?: string;
  readonly clickhouse_settings?: Record<string, unknown>;
}

const PRIVATE_URL = "http://private.invalid:8123";
const open: ClickHouseConnection<ReturnType<typeof server>>[] = [];

/** A server that answers its thread cap and records everything sent to it. */
function server({ readCap }: { readCap: () => string | null | Promise<string> }) {
  const sent: Sent[] = [];
  const answer = (rows: unknown[]) => ({
    json: async () => rows,
    stream: async function* () {},
  });
  return {
    sent,
    query: vi.fn(async (params: Sent) => {
      sent.push(params);
      return answer(params.query === THREAD_CAP_QUERY ? [{ cap: await readCap() }] : []);
    }),
    insert: vi.fn(async (params: Sent) => {
      sent.push(params);
    }),
    command: vi.fn(async (params: Sent) => {
      sent.push(params);
    }),
    close: vi.fn(async () => undefined),
  };
}

function routed({ readCap = () => "2" }: { readCap?: () => string | null | Promise<string> } = {}) {
  const servers = { shared: server({ readCap }), private: server({ readCap }) };
  const connection = ClickHouseConnection.create({
    configuration: ClickHouseConfigService.create().resolve({
      shared: { url: "http://shared.invalid:8123", cluster: "test" },
      privateRoutes: [{ organizationId: "org_1", url: PRIVATE_URL, cluster: "acme" }],
    }),
    router: createTenantRouter({
      table: parseRoutingTable({}),
      directory: { organizationForTenant: async () => "org_shared" },
    }),
    clientFactory: {
      create: ({ url }) => (url === PRIVATE_URL ? servers.private : servers.shared),
    },
  });
  open.push(connection);
  return { driver: routingDriver(connection), ...servers };
}

const read = (settings: QueryRequest["settings"], organizationId?: string): QueryRequest => ({
  tenantId: "",
  sql: "SELECT 1",
  ...(settings === undefined ? {} : { settings }),
  ...(organizationId === undefined ? {} : { organizationId }),
});
const threadsOf = (sent: readonly Sent[]) =>
  sent
    .filter(({ query }) => query !== THREAD_CAP_QUERY)
    .map(({ clickhouse_settings: settings }) => settings?.max_threads);
const capReads = (sent: readonly Sent[]) =>
  sent.filter(({ query }) => query === THREAD_CAP_QUERY).length;

afterEach(async () => {
  await Promise.all(open.splice(0).map((connection) => connection.closeOnce()));
});

describe("routingDriver thread cap", () => {
  describe("given an organisation's own server that allows 2 threads", () => {
    /** @scenario "A statement asks a private server for no more threads than it allows" */
    it("sends every kind of statement with 2 and reads the cap once", async () => {
      const { driver, private: own } = routed();
      const four = read({ max_threads: 4 }, "org_1");

      await Promise.all([driver.execute(four), driver.command(four)]);
      await driver.insert({
        tenantId: "",
        organizationId: "org_1",
        table: "trace_summaries",
        rows: [],
        settings: { max_threads: "4" },
      });
      for await (const _ of driver.stream(four)) void _;

      expect(threadsOf(own.sent)).toEqual([2, 2, 2, 2]);
      expect(capReads(own.sent)).toBe(1);
    });

    /** @scenario "A statement asks a private server for no more threads than it allows" */
    it("keeps a lower number, and reads nothing for a statement naming none", async () => {
      const { driver, private: own } = routed();

      await driver.execute(read(undefined, "org_1"));
      expect(capReads(own.sent)).toBe(0);
      await driver.execute(read({ max_threads: 1 }, "org_1"));

      expect(threadsOf(own.sent)).toEqual([undefined, 1]);
    });
  });

  describe("given an organisation's own server with no cap, or whose cap cannot be read", () => {
    /** @scenario "A statement asks a private server for no more threads than it allows" */
    it("sends the statement as written, and reads again after a failure", async () => {
      const uncapped = routed({ readCap: () => null });
      await uncapped.driver.execute(read({ max_threads: 4 }, "org_1"));
      expect(threadsOf(uncapped.private.sent)).toEqual([4]);

      const answers: (() => string)[] = [
        () => {
          throw new Error("connection reset");
        },
        () => "2",
      ];
      const flaky = routed({ readCap: () => answers.shift()?.() ?? null });
      await flaky.driver.execute(read({ max_threads: 4 }, "org_1"));
      await flaky.driver.execute(read({ max_threads: 4 }, "org_1"));
      expect(threadsOf(flaky.private.sent)).toEqual([4, 2]);
    });
  });

  describe("given an organisation's own server whose plan is made smaller", () => {
    /** @scenario "A smaller plan is learned from the first refusal" */
    it("reads the cap again after the server refuses a statement for its threads", async () => {
      let cap = "4";
      const { driver, private: own } = routed({ readCap: () => cap });
      const four = read({ max_threads: 4 }, "org_1");
      await driver.command(four);

      cap = "2";
      own.command.mockRejectedValueOnce(Object.assign(new Error("max_threads"), { code: "452" }));
      await expect(driver.command(four)).rejects.toThrow("max_threads");
      await driver.command(four);

      expect(threadsOf(own.sent)).toEqual([4, 2]);
      expect(capReads(own.sent)).toBe(2);
    });
  });

  describe("given an organisation's own server that has not answered its cap yet", () => {
    /** @scenario "A cancelled statement does not wait for the thread cap" */
    it("refuses the cancelled statement at once and sends the one that waits", async () => {
      let answerCap: (cap: string) => void = () => undefined;
      const { driver, private: own } = routed({
        readCap: () => new Promise<string>((resolve) => (answerCap = resolve)),
      });
      const cancelled = new AbortController();
      const waiting = driver.execute(read({ max_threads: 4 }, "org_1"));
      const refused = driver.execute({
        ...read({ max_threads: 4 }, "org_1"),
        signal: cancelled.signal,
      });

      cancelled.abort();

      await expect(refused).rejects.toBeInstanceOf(AcquireAbortedError);
      expect(threadsOf(own.sent)).toEqual([]);
      answerCap("2");
      await waiting;
      expect(threadsOf(own.sent)).toEqual([2]);
    });
  });

  describe("given the shared server", () => {
    /** @scenario "The shared server is sent the threads a statement names" */
    it("sends the statement's own number and reads no cap", async () => {
      const { driver, shared } = routed();

      await driver.execute(read({ max_threads: 4 }));

      expect(threadsOf(shared.sent)).toEqual([4]);
      expect(capReads(shared.sent)).toBe(0);
    });
  });
});

describe("routingDriver quorum", () => {
  const QUORUM = { async_insert: 0, insert_quorum: "auto", insert_quorum_parallel: 0 };
  const insertWith = async ({
    replicas,
    organizationId,
  }: {
    replicas?: number;
    organizationId?: string;
  }) => {
    const stores = routed();
    for (const store of [stores.private, stores.shared]) {
      store.query.mockImplementation(async (params: Sent) => {
        store.sent.push(params);
        if (replicas === undefined) throw new Error("no answer");
        return { json: async () => [{ replicas }], stream: async function* () {} };
      });
    }
    await stores.driver.insert({
      tenantId: "",
      table: "trace_evaluation_analytics",
      rows: [],
      settings: QUORUM,
      ...(organizationId === undefined ? {} : { organizationId }),
    });
    const sent = organizationId === undefined ? stores.shared.sent : stores.private.sent;
    return {
      quorum: sent.find(({ table }) => table !== undefined)?.clickhouse_settings?.insert_quorum,
      reads: sent.filter(({ query }) => query === REPLICA_COUNT_QUERY).length,
    };
  };

  /** @scenario "An insert waits for no quorum on a server of one replica" */
  it("drops the quorum only where an organisation's own server has one replica", async () => {
    const organizationId = "org_1";

    expect(await insertWith({ organizationId, replicas: 1 })).toEqual({
      quorum: undefined,
      reads: 1,
    });
    expect(await insertWith({ organizationId, replicas: 3 })).toEqual({ quorum: "auto", reads: 1 });
    expect(await insertWith({ organizationId })).toEqual({ quorum: "auto", reads: 1 });
    expect(await insertWith({ replicas: 1 })).toEqual({ quorum: "auto", reads: 0 });
  });
});
