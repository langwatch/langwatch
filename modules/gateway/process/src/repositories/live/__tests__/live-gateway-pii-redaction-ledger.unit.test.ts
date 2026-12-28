import type {
  ClickHouseQueryClient,
  ClickHouseServingServer,
  QueryRequest,
} from "@langwatch/clickhouse-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { Encryption, RateLimiter } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { redisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LiveGatewayRepositories } from "../live.gateway.repositories.ts";

const DAY = Date.UTC(2026, 10, 20);
const RANGE = { fromMs: DAY, toMs: DAY + 24 * 60 * 60 * 1000 };

/** One ClickHouse row of the ledger read: `batches` billed calls of 100 characters each. */
function ledgerRow({ organizationId, batches }: { organizationId: string; batches: number }) {
  return {
    Day: DAY,
    OrganizationId: organizationId,
    Batches: String(batches),
    Texts: String(batches),
    Characters: String(batches * 100),
    FreeCharacters: "0",
    PriceNanoUsd: String(batches * 50_000),
    CostUsd: 0,
  };
}

/** The ledger over the shared server and private ones, each answering with its own rows. */
function ledgerOver({
  routes,
  rowsOn,
  servingServerOf = (organizationId) => {
    const url = routes.get(organizationId);
    return url === undefined ? { kind: "shared" } : { kind: "private", url };
  },
}: {
  routes: ReadonlyMap<string, string>;
  rowsOn: (server: string) => ReturnType<typeof ledgerRow>[];
  servingServerOf?: (
    organizationId: string,
  ) => ClickHouseServingServer | Promise<ClickHouseServingServer>;
}) {
  const clickhouse = createApiFixture<ClickHouseQueryClient>({
    moveMark: () => "",
    privateRoutes: () => routes,
    query: vi.fn().mockImplementation(async ({ organizationId }: QueryRequest) => ({
      rows: rowsOn((organizationId && routes.get(organizationId)) || "shared"),
    })),
    servingServersOf: async ({ organizationIds }) =>
      new Map(
        await Promise.all(
          [...organizationIds].map(async (id) => [id, await servingServerOf(id)] as const),
        ),
      ),
  });
  return LiveGatewayRepositories.create({
    prisma: createApiFixture<PrismaClient>(),
    clickhouse,
    encryption: createApiFixture<Encryption>(),
    redis: redisDouble(),
    rateLimiter: createApiFixture<RateLimiter>(),
    config: { foldCacheTtlSeconds: 60 },
  }).piiRedactionLedger;
}

async function batchesByOrganization(ledger: ReturnType<typeof ledgerOver>) {
  const { days, unreadServers } = await ledger.findDays(RANGE);
  return {
    batches: Object.fromEntries(days.map((day) => [day.organizationId, day.batches])),
    unreadServers,
  };
}

describe("the PII redaction ledger over every ClickHouse server", () => {
  describe("given an organization whose older rows stayed on the server it moved from", () => {
    /** @scenario "pii.usage_by_org counts an organization that moved ClickHouse server once" */
    it("counts the organization on the server that serves it now, never both copies", async () => {
      const ledger = ledgerOver({
        routes: new Map([["org-moved", "http://own.test"]]),
        rowsOn: (server) =>
          server === "shared"
            ? [
                ledgerRow({ organizationId: "org-moved", batches: 449 }),
                ledgerRow({ organizationId: "org-shared", batches: 7 }),
              ]
            : [ledgerRow({ organizationId: "org-moved", batches: 543 })],
      });

      expect(await batchesByOrganization(ledger)).toEqual({
        batches: { "org-moved": 543, "org-shared": 7 },
        unreadServers: 0,
      });
    });

    it("counts it on the shared server again once it moved back", async () => {
      const ledger = ledgerOver({
        routes: new Map([["org-other", "http://own.test"]]),
        rowsOn: (server) => [
          ledgerRow({ organizationId: "org-back", batches: server === "shared" ? 600 : 543 }),
        ],
      });

      expect((await batchesByOrganization(ledger)).batches).toEqual({ "org-back": 600 });
    });

    it("leaves it out and counts one unread server while its own cannot be read", async () => {
      const ledger = ledgerOver({
        routes: new Map([["org-moved", "http://own.test"]]),
        rowsOn: (server) => {
          if (server !== "shared") throw new Error("private server unreachable");
          return [ledgerRow({ organizationId: "org-moved", batches: 449 })];
        },
      });

      expect(await batchesByOrganization(ledger)).toEqual({ batches: {}, unreadServers: 1 });
    });
  });

  describe("given an organization of a placement with a copy left on the shared server", () => {
    const PLACEMENT = "placement_free1";
    const PLACEMENT_URL = "http://managed.test/free1";
    const routes = new Map([[PLACEMENT, PLACEMENT_URL]]);
    const rowsOn = (server: string) => [
      ledgerRow({ organizationId: "org-moves", batches: server === "shared" ? 449 : 543 }),
    ];

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** @scenario "An organization that moves during a read over every server counts once" */
    it.each([
      { after: { kind: "private", url: PLACEMENT_URL } as const, batches: 543 },
      { after: { kind: "shared" } as const, batches: 449 },
    ])("counts it on the $after.kind server that serves it after the reads", async (times) => {
      const reads: string[] = [];
      const ledger = ledgerOver({
        routes,
        rowsOn: (server) => {
          reads.push(server);
          return rowsOn(server);
        },
        servingServerOf: () => (reads.length === 2 ? times.after : { kind: "unavailable" }),
      });

      expect(await batchesByOrganization(ledger)).toEqual({
        batches: { "org-moves": times.batches },
        unreadServers: 0,
      });
    });

    it("counts one unread server where this process cannot reach the server that serves it", async () => {
      const ledger = ledgerOver({
        routes,
        rowsOn,
        servingServerOf: () => ({ kind: "unavailable" }),
      });

      expect(await batchesByOrganization(ledger)).toEqual({ batches: {}, unreadServers: 1 });
    });

    /** @scenario "A lookup of the serving servers that hangs does not hold a read for ever" */
    it("ends once the lookup had its time, and says no server's rows were counted", async () => {
      const passed = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(passed.signal);
      const ledger = ledgerOver({
        routes,
        rowsOn,
        servingServerOf: () => {
          queueMicrotask(() => passed.abort(new Error("the lookup had its time")));
          return new Promise<never>(() => undefined);
        },
      });

      expect(await batchesByOrganization(ledger)).toEqual({ batches: {}, unreadServers: 2 });
    });
  });

  describe("given two organizations on one private server", () => {
    /** @scenario "pii.usage_by_org reports a server as unread when its organization moves during the read" */
    it("counts the server as unread when the organization it is reached by moves away meanwhile", async () => {
      const routes = new Map([
        ["org-a", "http://own.test"],
        ["org-b", "http://own.test"],
      ]);
      const ledger = ledgerOver({
        routes,
        rowsOn: () => {
          routes.delete("org-a");
          return [ledgerRow({ organizationId: "org-b", batches: 22 })];
        },
      });

      expect(await batchesByOrganization(ledger)).toEqual({ batches: {}, unreadServers: 1 });
    });

    it("counts both from the one read of that server", async () => {
      const ledger = ledgerOver({
        routes: new Map([
          ["org-a", "http://own.test"],
          ["org-b", "http://own.test"],
        ]),
        rowsOn: (server) =>
          server === "shared"
            ? []
            : [
                ledgerRow({ organizationId: "org-a", batches: 2 }),
                ledgerRow({ organizationId: "org-b", batches: 3 }),
              ],
      });

      expect((await batchesByOrganization(ledger)).batches).toEqual({ "org-a": 2, "org-b": 3 });
    });
  });
});
