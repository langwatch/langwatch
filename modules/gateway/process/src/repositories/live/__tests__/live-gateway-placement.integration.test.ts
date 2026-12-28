/** @vitest-environment node */

/**
 * The gateway's reads over every organization, where two of them share a placement: each counted
 * once, on the server that serves it, over a real ClickHouse (ADR-293).
 * @see specs/private-dataplane/clickhouse-placement.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { routedTestQueryClient } from "@langwatch/clickhouse-client/testing";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { Encryption, RateLimiter } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { redisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { GatewayRepositories } from "../../gateway.repositories.ts";
import { LiveGatewayRepositories } from "../live.gateway.repositories.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const PLACEMENT = "placement_free1";
const DAY = Date.UTC(2026, 10, 20);
const HOUR = 60 * 60 * 1000;
const run = nanoid(8).replaceAll("_", "x");
const organization = (name: string) => `org-${name}-${run}`;
/** Moved to the placement, its rows still on the shared server. */
const MOVED = organization("moved");
/** Signed up on the placement. */
const BORN_THERE = organization("born-there");
const ON_SHARED = organization("on-shared");
/** Has a server of its own, and rows left on the placement it was on before. */
const ON_ITS_OWN = organization("on-its-own");

/** The admitted and the billed row of one organization on one server. */
function rowsOf({ organizationId, server }: { organizationId: string; server: string }) {
  const row = ({ kind, status, metadata }: { kind: string; status: string; metadata: object }) => ({
    TenantId: organizationId.replace("org-", "project-"),
    GatewayRequestId: `${kind}-${organizationId}-${server}`,
    OrganizationId: organizationId,
    VirtualKeyId: "",
    Model: "pii-redaction-model",
    RequestType: kind === "billed" ? "pii_redaction" : "chat",
    Status: status,
    CostNanoUSD: 50_000,
    Metadata: JSON.stringify(metadata),
    OccurredAt: new Date(DAY + HOUR).toISOString().replace("T", " ").replace("Z", ""),
    EventTimestamp: 1,
  });
  return [
    row({ kind: "open", status: "admitted", metadata: {} }),
    row({
      kind: "billed",
      status: "confirmed",
      metadata: { pii_redaction: { cost_usd: 0.000001, characters: 100, texts: 1 } },
    }),
  ];
}

describe.skipIf(!enabled)("given organizations on a placement, on shared and on their own", () => {
  let clients: ClickHouseClient[] = [];
  let routed: ReturnType<typeof routedTestQueryClient> | undefined;
  let repositories: GatewayRepositories;

  beforeAll(async () => {
    const endpoints = await startMigratedTestClickHouses({
      suite: "gateway-placement",
      names: ["shared", "placement", "own"],
      environment: process.env,
    });
    const [shared, placement, own] = endpoints;
    if (!shared || !placement || !own) throw new Error("Three test databases are needed");
    clients = endpoints.map(({ url }) => createClient({ url }));
    const stored = [
      { server: "shared", organizationIds: [ON_SHARED, MOVED] },
      { server: "placement", organizationIds: [MOVED, BORN_THERE, ON_ITS_OWN] },
      { server: "own", organizationIds: [ON_ITS_OWN] },
    ];
    for (const [index, { server, organizationIds }] of stored.entries()) {
      await clients[index]?.command({ query: "TRUNCATE TABLE gateway_spend" });
      await clients[index]?.insert({
        table: "gateway_spend",
        format: "JSONEachRow",
        values: organizationIds.flatMap((organizationId) => rowsOf({ organizationId, server })),
      });
    }
    routed = routedTestQueryClient({
      sharedUrl: shared.url,
      privateUrls: { [PLACEMENT]: placement.url, [ON_ITS_OWN]: own.url },
      directory: {
        organizationForTenant: async (tenantId) => tenantId.replace("project-", "org-"),
        recordedPrivateDataplaneOf: async (organizationId) => ({
          clickhouseLabel: [MOVED, BORN_THERE].includes(organizationId) ? PLACEMENT : null,
          s3Label: null,
        }),
      },
    });
    repositories = LiveGatewayRepositories.create({
      prisma: createApiFixture<PrismaClient>(),
      clickhouse: routed.client,
      encryption: createApiFixture<Encryption>(),
      redis: redisDouble(),
      rateLimiter: createApiFixture<RateLimiter>(),
      config: { foldCacheTtlSeconds: 60 },
    });
  }, 240_000);

  afterAll(async () => {
    await routed?.close();
    for (const client of clients) {
      await client.command({ query: "TRUNCATE TABLE gateway_spend" });
      await client.close();
    }
  });

  /** @scenario "The gateway counts the organizations of a placement once, on the placement" */
  it("finds each open admission once, on the server that serves its organization", async () => {
    const open = await repositories.openAdmissions.findOpenAdmissions({
      now: DAY + 3 * HOUR,
      graceMs: HOUR,
      lookbackMs: 6 * HOUR,
    });

    expect(open.map(({ gatewayRequestId }) => gatewayRequestId).toSorted()).toEqual(
      [
        `open-${ON_SHARED}-shared`,
        `open-${MOVED}-placement`,
        `open-${BORN_THERE}-placement`,
        `open-${ON_ITS_OWN}-own`,
      ].toSorted(),
    );
  });

  /** @scenario "The gateway counts the organizations of a placement once, on the placement" */
  it("counts the PII redaction usage of each organization once", async () => {
    const { days, unreadServers } = await repositories.piiRedactionLedger.findDays({
      fromMs: DAY,
      toMs: DAY + 24 * HOUR,
    });

    expect(unreadServers).toBe(0);
    expect(
      days.map(({ organizationId, batches }) => `${organizationId}: ${batches}`).toSorted(),
    ).toEqual([ON_SHARED, MOVED, BORN_THERE, ON_ITS_OWN].map((id) => `${id}: 1`).toSorted());
  });
});
