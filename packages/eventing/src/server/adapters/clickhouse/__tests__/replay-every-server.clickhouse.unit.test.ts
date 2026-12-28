/** Spec: packages/eventing/specs/projection-replay.feature */
import {
  ClickHouseNotConfiguredError,
  type ClickHouseServingServer,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it, vi } from "vitest";

import { EventingClickHouseReplayEventSource } from "../replay-event-source.clickhouse.ts";

type Variables = Record<string, string>;

const PLACEMENT = "placement_free1";
const MANAGED_URL = "http://managed.test/free1";
const LISTING = { eventTypes: ["lw.test.thing_happened"], sinceMs: 0 };

/** A source whose servers answer `answer`, by the organization or placement each read names. */
function replaySource({
  privateRoutes = {},
  moveMark = () => "",
  servingServerOf = (tenantId) =>
    tenantId === "shared_tenant" ? { kind: "shared" } : { kind: "private", url: MANAGED_URL },
  answer,
}: {
  privateRoutes?: Record<string, string>;
  moveMark?: () => string;
  servingServerOf?: (tenantId: string) => ClickHouseServingServer;
  answer: (organizationId: string | undefined) => unknown[];
}) {
  const query = vi.fn(async (request: QueryRequest) => ({ rows: answer(request.organizationId) }));
  const clickhouse = clickHouseQueryClientDouble({
    query,
    privateRoutes: () => new Map(Object.entries(privateRoutes)),
    moveMark,
    servingServersOfTenants: async ({ tenantIds }) =>
      new Map([...tenantIds].map((tenantId) => [tenantId, servingServerOf(tenantId)])),
  });
  const source = new EventingClickHouseReplayEventSource({ clickhouse, lean: (event) => event });
  return { source, query };
}

describe("given a process with private routes", () => {
  describe("when two of them lead to one server", () => {
    /** @scenario "A replay across every tenant asks each server once" */
    it("asks the shared server and the private server once each", async () => {
      const { source, query } = replaySource({
        privateRoutes: {
          [PLACEMENT]: MANAGED_URL,
          organization_same: MANAGED_URL,
        },
        answer: (organizationId) => [{ tenantId: organizationId ?? "shared_tenant" }],
      });

      expect(await source.discoverTenants(LISTING)).toEqual([PLACEMENT, "shared_tenant"]);
      expect(query.mock.calls.map(([request]) => request.organizationId)).toEqual([
        undefined,
        PLACEMENT,
      ]);
    });
  });

  describe("when a private route leads to the shared server's own database", () => {
    /** @scenario "A replay counts each tenant's events once where two routes store them" */
    it("counts the events once", async () => {
      const { source } = replaySource({
        privateRoutes: { organization_same: MANAGED_URL },
        answer: () => [
          { tenantId: "shared_tenant", totalEvents: "3" },
          { tenantId: "private_tenant", totalEvents: "4" },
        ],
      });

      expect(await source.countEventsForAggregates(LISTING)).toBe(7);
    });
  });

  describe("when one of the servers does not answer", () => {
    /** @scenario "A server that does not answer fails the replay's listing" */
    it("fails the listing", async () => {
      const { source } = replaySource({
        privateRoutes: { [PLACEMENT]: MANAGED_URL },
        answer: (organizationId) => {
          if (organizationId === PLACEMENT) throw new Error("the placement did not answer");
          return [{ tenantId: "shared_tenant" }];
        },
      });

      await expect(source.discoverTenants(LISTING)).rejects.toThrow("the placement did not answer");
    });
  });

  describe("when a tenant is on a server this process has no route to", () => {
    /** @scenario "A replay fails where a tenant's server cannot be reached" */
    it("fails the listing and names the tenant", async () => {
      const { source } = replaySource({
        privateRoutes: { [PLACEMENT]: MANAGED_URL },
        servingServerOf: () => ({ kind: "unavailable" }),
        answer: (organizationId) => (organizationId === undefined ? [{ tenantId: "left" }] : []),
      });

      await expect(source.discoverTenants(LISTING)).rejects.toThrow(
        "no route to the server of these tenants: left",
      );
    });
  });

  describe("when the install has no shared server", () => {
    /** @scenario "An install with only private servers lists its replay's tenants" */
    it("lists the private server's tenants", async () => {
      const { source } = replaySource({
        privateRoutes: { [PLACEMENT]: MANAGED_URL },
        answer: (organizationId) => {
          if (organizationId === undefined) throw new ClickHouseNotConfiguredError();
          return [{ tenantId: "placed_tenant" }];
        },
      });

      expect(await source.discoverTenants(LISTING)).toEqual(["placed_tenant"]);
    });
  });
});

describe("given a staged route that a switch turns on while a replay reads", () => {
  /** @scenario "A replay asks the server that a switch brought while it read" */
  it.each<{ before: string; privateRoutes: Variables }>([
    { before: "no private route", privateRoutes: {} },
    { before: "another private route", privateRoutes: { organization_own: "http://own.test/own" } },
  ])("lists the tenant on that server, from $before", async ({ privateRoutes: before }) => {
    const privateRoutes: Record<string, string> = { ...before };
    const { source, query } = replaySource({
      privateRoutes,
      moveMark: () => Object.keys(privateRoutes).join(),
      servingServerOf: () =>
        PLACEMENT in privateRoutes ? { kind: "private", url: MANAGED_URL } : { kind: "shared" },
      answer: () => {
        privateRoutes[PLACEMENT] = MANAGED_URL;
        return [{ tenantId: "moved_tenant" }];
      },
    });

    expect(await source.discoverTenants(LISTING)).toEqual(["moved_tenant"]);
    expect(query.mock.calls.at(-1)?.[0].organizationId).toBe(PLACEMENT);
  });
});

describe("given a process with no private route", () => {
  /** @scenario "A process with no private route sends each replay listing once" */
  it("sends one statement a listing, naming no organization", async () => {
    const { source, query } = replaySource({ answer: () => [] });

    await source.discoverTenants(LISTING);
    await source.discoverAffectedAggregates(LISTING);
    await source.countEventsForAggregates(LISTING);

    const requests = query.mock.calls.map(([request]) => request);
    expect(requests.map((request) => request.tenantId)).toEqual(["", "", ""]);
    expect(requests.filter((request) => "organizationId" in request)).toEqual([]);
  });
});
