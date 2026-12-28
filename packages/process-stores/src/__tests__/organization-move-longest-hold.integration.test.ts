/** @vitest-environment node */

/**
 * API requests that write while a hold runs to its longest time, with the record of the move on a
 * real Postgres and the rows on a real ClickHouse. Requires LANGWATCH_TEST_DATABASE_URL.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import { OrganizationMoveLedger } from "../organization-move-ledger.ts";
import { prismaOrganizationMoveRecords } from "../organization-move-records.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const isEnabled = Boolean(DB_URL && (process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI));

/** The driver's own limits: `MOVE_TIMING` in @langwatch/clickhouse-migrations. */
const HOLD = { forMs: 10_000, renewEveryMs: 2_000, maxMs: 15_000 };
/** `langwatch ui call`, the shortest client: REQUEST_TIMEOUT_MS in the CLI. */
const CLIENT_GIVES_UP_AFTER_MS = 20_000;

describe.skipIf(!isEnabled)("given a hold whose driver never switches", () => {
  const organizationId = `org-hold-${randomUUID()}`;
  const { client: prisma } = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:process-stores:test:longest-hold"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const ledger = OrganizationMoveLedger.create({
    prisma,
    organizationId,
    label: "acme",
    rosterTable: '"unused"',
  });
  let clickhouse: ClickHouseClient;
  let database: string;
  let member: ReturnType<typeof buildClickHouse>;
  let api: Server;

  /** One request, as a client with that limit sends it. */
  async function save(id: string): Promise<{ id: string; status: number }> {
    const { port } = api.address() as AddressInfo;
    const answer = await fetch(`http://127.0.0.1:${port}/${id}`, {
      method: "POST",
      signal: AbortSignal.timeout(CLIENT_GIVES_UP_AFTER_MS),
    });
    return { id, status: answer.status };
  }

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "organization-move-longest-hold",
      names: [`shared_${randomUUID().slice(0, 8)}`],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No test database");
    database = endpoint.database;
    clickhouse = createClient({ url: endpoint.url });
    await clickhouse.command({
      query: "CREATE TABLE notes (TenantId String, Id String) ENGINE = MergeTree ORDER BY Id",
    });
    await prisma.organization.create({
      data: { id: organizationId, name: "ACME", slug: organizationId },
    });
    member = buildClickHouse({
      config: {
        url: endpoint.url,
        stagedRoutes: [{ organizationId, label: "acme", url: "http://localhost:1/unused" }],
      },
      directory: {
        organizationForTenant: async () => organizationId,
        recordedPrivateDataplaneOf: async () => ({ clickhouseLabel: null, s3Label: null }),
      },
      role: "api",
      moveRecords: prismaOrganizationMoveRecords(prisma),
    });
    await member.answer?.();
    api = createServer((request, response) => {
      const rows = [{ TenantId: "project_acme", Id: request.url?.slice(1) }];
      void member.value
        .insert({ tenantId: "project_acme", table: "notes", rows })
        .then(() => 200)
        .catch(() => 503)
        .then((status) => response.writeHead(status).end());
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  }, 180_000);

  afterAll(async () => {
    api.close();
    await member.close?.();
    await clickhouse.command({ query: `DROP DATABASE ${database} SYNC` });
    await clickhouse.close();
    await prisma.$executeRaw`DELETE FROM "ClickHouseServerMove" WHERE "organizationId" = ${organizationId}`;
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  /** @scenario "A hold that ends at its longest time fails no request" */
  it("stores every request's row once, before the shortest client gives up", async () => {
    const prepared = await ledger.prepare({
      from: await ledger.read(),
      direction: "out",
      way: { writeDatabase: "langwatch_move_acme_1", writeRole: null, returnRole: null },
    });
    const number = await ledger.hold({ number: prepared, forMs: HOLD.forMs });
    // The move's database does not exist, so a write that missed the hold is refused by the server.
    const requests = [save("request-0")];
    let isHeld = true;
    while (isHeld) {
      await pause(HOLD.renewEveryMs);
      requests.push(save(`request-${requests.length}`));
      isHeld = await ledger.renew({ number, forMs: HOLD.forMs, maxMs: HOLD.maxMs }).then(
        () => true,
        () => false,
      );
    }
    const answers = await Promise.all(requests);
    const stored = await clickhouse.query({
      query: "SELECT Id AS id, 200 AS status FROM notes ORDER BY id",
      format: "JSONEachRow",
    });

    expect(answers.length).toBeGreaterThan(7);
    expect(await stored.json()).toEqual(answers);
  }, 60_000);
});
