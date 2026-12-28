/** Spec: packages/eventing/specs/projection-replay.feature */
import { ClickHouseNotConfiguredError, type QueryRequest } from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it, vi } from "vitest";

import { EventingClickHouseReplayEventSource } from "../replay-event-source.clickhouse.ts";

const PLACEMENT = "placement_free1";
const LISTING = { eventTypes: ["lw.test.thing_happened"], sinceMs: 0 };

/** A source whose servers answer `answer`, by the organization or placement each read names. */
function replaySource({
  privateRoutes = {},
  answer,
}: {
  privateRoutes?: Record<string, string>;
  answer: (organizationId: string | undefined) => unknown[];
}) {
  const query = vi.fn(async (request: QueryRequest) => ({ rows: answer(request.organizationId) }));
  const clickhouse = clickHouseQueryClientDouble({
    query,
    privateRoutes: () => new Map(Object.entries(privateRoutes)),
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
          [PLACEMENT]: "http://managed.test/free1",
          organization_same: "http://managed.test/free1",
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

  describe("when one of the servers does not answer", () => {
    /** @scenario "A server that does not answer fails the replay's listing" */
    it("fails the listing", async () => {
      const { source } = replaySource({
        privateRoutes: { [PLACEMENT]: "http://managed.test/free1" },
        answer: (organizationId) => {
          if (organizationId === PLACEMENT) throw new Error("the placement did not answer");
          return [{ tenantId: "shared_tenant" }];
        },
      });

      await expect(source.discoverTenants(LISTING)).rejects.toThrow("the placement did not answer");
    });
  });

  describe("when the install has no shared server", () => {
    /** @scenario "An install with only private servers lists its replay's tenants" */
    it("lists the private server's tenants", async () => {
      const { source } = replaySource({
        privateRoutes: { [PLACEMENT]: "http://managed.test/free1" },
        answer: (organizationId) => {
          if (organizationId === undefined) throw new ClickHouseNotConfiguredError();
          return [{ tenantId: "placed_tenant" }];
        },
      });

      expect(await source.discoverTenants(LISTING)).toEqual(["placed_tenant"]);
    });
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
